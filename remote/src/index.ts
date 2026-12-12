// End-to-end encryption between the inbox on the owner's laptop and their phones, through a relay
// that only ever sees ciphertext. Same code in the laptop's backend (Node) and on the website
// (browser): audited pure-JS primitives (@noble).
//
// THE INBOX KEY
//   The laptop makes a random 32-byte inbox key S. It never reaches our servers. A phone gets it once,
//   by pairing with the owner's 6-digit code, and keeps it.
//
// PAIRING A PHONE (CPace on ristretto255, a balanced PAKE): the code is never sent or stored off the
// laptop, and what passes through the relay lets nobody test codes offline: each guess has to be a
// real pairing attempt, which the laptop counts (one every 30 s) and reports to the owner.
//   G = hash_to_ristretto255(code | sid, DST "ainbox-pair-v1-CPace-ristretto255")   (RFC 9380)
//   phone -> laptop  hello  { sid, Y_p = y_p·G, label }
//   laptop -> phone  reply  { sid, Y_l = y_l·G }
//   both:  K = y·Y_other (refused if the identity), ISK = SHA-512("ainbox pair isk" | sid | K | Y_p | Y_l | label)
//          k_phone, k_laptop, k_box = HKDF-SHA256(ISK, info "phone" / "laptop" / "box")
//   phone -> laptop  proof  { sid, mac = HMAC(k_phone, "phone" | sid | Y_p | Y_l) }
//   laptop: a wrong proof (or none within a minute) is a wrong code. Only after a right one:
//   laptop -> phone  done   { sid, mac = HMAC(k_laptop, "laptop" | sid | Y_p | Y_l), box = AES-256-GCM(k_box, S) }
//   The phone checks the laptop's mac (a relay without the code can't make it), opens S, keeps it.
//   A relay in the middle gets one guess per attempt, like anyone else; it never sees K or S.
//
// A SESSION (each time a phone connects)
//   K_auth = HKDF-SHA256(ikm S, salt "ainbox v1", info "auth").
//   phone -> laptop  hello   { sid, eP, nP, label, mac = HMAC(K_auth, "hello" | sid | eP | nP | label) }
//   laptop -> phone  welcome { sid, eL, nL, mac = HMAC(K_auth, "welcome" | sid | eP | nP | label | eL | nL) }
//   eP, eL: fresh X25519 public keys; nP, nL: 16 random bytes. Only a holder of S can make either mac.
//   k = HKDF-SHA256(ikm X25519(e, e'), salt S, info "session" | sid | eP | eL | nP | nL, 64 bytes):
//   first half phone -> laptop, second half laptop -> phone (forward secrecy from the fresh keys).
//   Frames: AES-256-GCM, nonce = 4 zero bytes + 8-byte big-endian counter per direction, aad = sid |
//   direction; each side accepts only the next counter (no replay, no reordering, no loss unnoticed).
//   Every "a | b" above is length-prefixed (4-byte big-endian length, then the bytes).
//
// What the relay sees: who (which account's phone and laptop) and how much, when. Not content.
// The owner chooses the code: a guessable one (123456, a birth year) is the owner's choice to make.
import { gcm } from "@noble/ciphers/aes.js";
import { ristretto255, ristretto255_hasher, x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const utf8 = (s: string) => enc.encode(s);

// ---- bytes

export function toB64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Length-prefixed concatenation, so no two different lists give the same bytes. */
function join(...parts: (Uint8Array | string)[]): Uint8Array {
  const bs = parts.map((p) => (typeof p === "string" ? utf8(p) : p));
  const out = new Uint8Array(bs.reduce((n, b) => n + 4 + b.length, 0));
  let o = 0;
  for (const b of bs) {
    new DataView(out.buffer).setUint32(o, b.length);
    out.set(b, o + 4);
    o += 4 + b.length;
  }
  return out;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

// ---- the inbox key

export const KEY_BYTES = 32;

export function newInboxKey(): Uint8Array {
  return randomBytes(KEY_BYTES);
}

/** A short public name for one version of the key (it changes when a phone is removed). */
export function keyIdOf(key: Uint8Array): string {
  return [...sha256(join("ainbox key id", key)).subarray(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// ---- pairing a phone with the owner's 6-digit code

/** What a code must look like; null when fine. Any 6 digits: the owner chooses. */
export function codeProblem(code: string): string | null {
  return /^\d{6}$/.test(code) ? null : "The code is 6 digits";
}

export type PairHello = { step: "hello"; v: 1; sid: string; y: string; label: string };
export type PairReply = { step: "reply"; v: 1; sid: string; y: string };
export type PairProof = { step: "proof"; v: 1; sid: string; mac: string };
export type PairDone = { step: "done"; v: 1; sid: string; mac: string; box: string; keyId: string };
export type PairMsg = PairHello | PairReply | PairProof | PairDone;

export class WrongCode extends Error {
  constructor(why = "That's not the code") {
    super(why);
    this.name = "WrongCode";
  }
}

const PAIR_DST = "ainbox-pair-v1-CPace-ristretto255";
const BOX_AAD = utf8("ainbox inbox key box v1");
type Point = InstanceType<typeof ristretto255.Point>;

const generator = (code: string, sid: string): Point => ristretto255_hasher.hashToCurve(join("code", code, "sid", sid), { DST: PAIR_DST }) as Point;

/** A fresh secret scalar, never zero. */
function secretScalar(): bigint {
  for (;;) {
    const y = ristretto255_hasher.hashToScalar(randomBytes(64));
    if (y !== 0n) return y;
  }
}

function pointOf(b64: string): Point {
  let p: Point;
  try {
    p = ristretto255.Point.fromBytes(fromB64(b64));
  } catch {
    throw new BadHandshake("malformed pairing message");
  }
  if (p.is0()) throw new BadHandshake("malformed pairing message");
  return p;
}

function pairKeys(y: bigint, other: Point, sid: string, yP: Uint8Array, yL: Uint8Array, label: string) {
  const k = other.multiply(y);
  if (k.is0()) throw new BadHandshake("malformed pairing message");
  const isk = sha512(join("ainbox pair isk", sid, k.toBytes(), yP, yL, label));
  const derive = (info: string) => hkdf(sha256, isk, undefined, utf8(info), 32);
  return {
    phoneMac: hmac(sha256, derive("phone"), join("phone", sid, yP, yL)),
    laptopMac: hmac(sha256, derive("laptop"), join("laptop", sid, yP, yL)),
    box: derive("box"),
  };
}

/**
 * Phone side of pairing: send `hello`; give the laptop's reply to `proof()` and send what it returns;
 * give the laptop's done to `finish()`, which returns the inbox key (or throws WrongCode).
 */
export function phonePair(code: string, label: string) {
  const sid = toB64(randomBytes(12));
  const y = secretScalar();
  const yP = generator(code, sid).multiply(y).toBytes();
  const lbl = label.slice(0, 80);
  const hello: PairHello = { step: "hello", v: 1, sid, y: toB64(yP), label: lbl };
  let keys: ReturnType<typeof pairKeys> | null = null;
  return {
    hello,
    proof(r: PairReply): PairProof {
      if (r.step !== "reply" || r.v !== 1 || r.sid !== sid) throw new BadHandshake("not an answer to this pairing");
      const other = pointOf(r.y);
      keys = pairKeys(y, other, sid, yP, other.toBytes(), lbl);
      return { step: "proof", v: 1, sid, mac: toB64(keys.phoneMac) };
    },
    finish(d: PairDone): Uint8Array {
      if (!keys || d.step !== "done" || d.v !== 1 || d.sid !== sid) throw new BadHandshake("not an answer to this pairing");
      // Only the laptop that knows the code can make this mac (not a relay in the middle).
      if (!sameBytes(keys.laptopMac, fromB64(d.mac))) throw new WrongCode("The computer didn't prove it knows the code");
      const raw = fromB64(d.box);
      let key: Uint8Array;
      try {
        key = gcm(keys.box, raw.subarray(0, 12), BOX_AAD).decrypt(raw.subarray(12));
      } catch {
        throw new WrongCode("The inbox key didn't open");
      }
      if (key.length !== KEY_BYTES || keyIdOf(key) !== d.keyId) throw new WrongCode("The inbox key didn't open");
      return key;
    },
  };
}

/**
 * Laptop side of pairing, for one phone's hello: send `reply`; `check(proof)` says whether the phone
 * knew the code; only then `done(inboxKey)` gives the message that hands the key over.
 */
export function laptopPair(code: string, h: PairHello) {
  if (h.step !== "hello" || h.v !== 1 || typeof h.sid !== "string" || !h.sid || h.sid.length > 64) throw new BadHandshake("unknown version");
  const lbl = String(h.label ?? "").slice(0, 80);
  const phone = pointOf(h.y);
  const y = secretScalar();
  const yL = generator(code, h.sid).multiply(y).toBytes();
  const keys = pairKeys(y, phone, h.sid, phone.toBytes(), yL, lbl);
  let proven = false;
  return {
    label: lbl,
    reply: { step: "reply", v: 1, sid: h.sid, y: toB64(yL) } as PairReply,
    check(p: PairProof): boolean {
      proven = p?.step === "proof" && p.v === 1 && p.sid === h.sid && typeof p.mac === "string" && sameBytes(keys.phoneMac, fromB64(p.mac));
      return proven;
    },
    done(inboxKey: Uint8Array): PairDone {
      if (!proven) throw new WrongCode();
      const nonce = randomBytes(12);
      const ct = gcm(keys.box, nonce, BOX_AAD).encrypt(inboxKey);
      const box = new Uint8Array(12 + ct.length);
      box.set(nonce);
      box.set(ct, 12);
      return { step: "done", v: 1, sid: h.sid, mac: toB64(keys.laptopMac), box: toB64(box), keyId: keyIdOf(inboxKey) };
    },
  };
}

// ---- sessions

export interface Hello {
  v: 1;
  sid: string;
  e: string;
  n: string;
  /** What the phone calls itself ("iPhone · Safari"), shown on the laptop. */
  label: string;
  mac: string;
}

export interface Welcome {
  v: 1;
  sid: string;
  e: string;
  n: string;
  mac: string;
}

export class BadHandshake extends Error {
  constructor(why: string) {
    super(`Handshake refused: ${why}`);
    this.name = "BadHandshake";
  }
}

const authKey = (key: Uint8Array) => hkdf(sha256, key, utf8("ainbox v1"), utf8("auth"), 32);

/** One direction's sealing, or opening, with its counter. */
class Lane {
  private n = 0n;
  private readonly key: Uint8Array;
  private readonly aad: Uint8Array;
  constructor(key: Uint8Array, aad: Uint8Array) {
    this.key = key;
    this.aad = aad;
  }
  private nonce() {
    const b = new Uint8Array(12);
    new DataView(b.buffer).setBigUint64(4, this.n);
    return b;
  }
  seal(plain: Uint8Array): Uint8Array {
    const out = gcm(this.key, this.nonce(), this.aad).encrypt(plain);
    this.n++;
    return out;
  }
  open(sealed: Uint8Array): Uint8Array {
    let out: Uint8Array;
    try {
      out = gcm(this.key, this.nonce(), this.aad).decrypt(sealed);
    } catch {
      throw new Error("A frame failed to decrypt (tampered, replayed or out of order)");
    }
    this.n++;
    return out;
  }
}

/** An open session: seal what you send, open what you receive. JSON in, JSON out. */
export class Session {
  readonly sid: string;
  private readonly out: Lane;
  private readonly in: Lane;
  constructor(sid: string, send: Lane, receive: Lane) {
    this.sid = sid;
    this.out = send;
    this.in = receive;
  }
  sealBytes(b: Uint8Array): string {
    return toB64(this.out.seal(b));
  }
  openBytes(s: string): Uint8Array {
    return this.in.open(fromB64(s));
  }
  seal(msg: unknown): string {
    return this.sealBytes(utf8(JSON.stringify(msg)));
  }
  open<T = unknown>(s: string): T {
    return JSON.parse(dec.decode(this.openBytes(s))) as T;
  }
}

function sessionKeys(key: Uint8Array, shared: Uint8Array, sid: string, eP: Uint8Array, eL: Uint8Array, nP: Uint8Array, nL: Uint8Array) {
  const okm = hkdf(sha256, shared, key, join("session", sid, eP, eL, nP, nL), 64);
  return { p2l: okm.subarray(0, 32), l2p: okm.subarray(32, 64) };
}

const lanes = (k: { p2l: Uint8Array; l2p: Uint8Array }, sid: string) => ({ p2l: () => new Lane(k.p2l, utf8(`${sid}|p2l`)), l2p: () => new Lane(k.l2p, utf8(`${sid}|l2p`)) });

/** Phone side: the hello to send, and how to finish once the laptop's welcome arrives. */
export function phoneHello(key: Uint8Array, label: string): { hello: Hello; finish: (w: Welcome) => Session } {
  const sid = toB64(randomBytes(12));
  const priv = x25519.utils.randomSecretKey();
  const eP = x25519.getPublicKey(priv);
  const nP = randomBytes(16);
  const ak = authKey(key);
  const hello: Hello = { v: 1, sid, e: toB64(eP), n: toB64(nP), label: label.slice(0, 80), mac: toB64(hmac(sha256, ak, join("hello", sid, eP, nP, label.slice(0, 80)))) };
  return {
    hello,
    finish(w) {
      if (w.v !== 1 || w.sid !== sid) throw new BadHandshake("not an answer to this hello");
      const eL = fromB64(w.e);
      const nL = fromB64(w.n);
      const want = hmac(sha256, ak, join("welcome", sid, eP, nP, hello.label, eL, nL));
      if (!sameBytes(want, fromB64(w.mac))) throw new BadHandshake("the laptop doesn't hold this inbox key");
      const k = sessionKeys(key, x25519.getSharedSecret(priv, eL), sid, eP, eL, nP, nL);
      const l = lanes(k, sid);
      return new Session(sid, l.p2l(), l.l2p());
    },
  };
}

/** Laptop side: check a phone's hello; the welcome to send back and the session. */
export function laptopWelcome(key: Uint8Array, h: Hello): { welcome: Welcome; session: Session } {
  if (h.v !== 1 || typeof h.sid !== "string" || !h.sid) throw new BadHandshake("unknown version");
  const eP = fromB64(h.e);
  const nP = fromB64(h.n);
  if (eP.length !== 32 || nP.length !== 16) throw new BadHandshake("malformed");
  const ak = authKey(key);
  if (!sameBytes(hmac(sha256, ak, join("hello", h.sid, eP, nP, h.label)), fromB64(h.mac))) throw new BadHandshake("the phone doesn't hold this inbox key");
  const priv = x25519.utils.randomSecretKey();
  const eL = x25519.getPublicKey(priv);
  const nL = randomBytes(16);
  const welcome: Welcome = { v: 1, sid: h.sid, e: toB64(eL), n: toB64(nL), mac: toB64(hmac(sha256, ak, join("welcome", h.sid, eP, nP, h.label, eL, nL))) };
  const k = sessionKeys(key, x25519.getSharedSecret(priv, eP), h.sid, eP, eL, nP, nL);
  const l = lanes(k, h.sid);
  return { welcome, session: new Session(h.sid, l.l2p(), l.p2l()) };
}

// ---- what travels inside a session: the phone's HTTP calls to the inbox, and their answers

export interface TunnelRequest {
  t: "req";
  id: number;
  method: string;
  /** Only /api/... and /me reach the inbox (the laptop checks). */
  path: string;
  headers: Record<string, string>;
  body?: string;
}

export interface TunnelResponse {
  t: "res";
  id: number;
  status: number;
  headers: Record<string, string>;
  /** Base64, so any content type passes. */
  body: string;
}

export type Tunneled = TunnelRequest | TunnelResponse;

// ---- what the relay carries (plain JSON on its WebSocket; `data` is a sealed frame or a handshake)

export type RelayToLaptop = { t: "hello"; conn: string; hello: Hello } | { t: "pair"; conn: string; msg: PairMsg } | { t: "frame"; conn: string; data: string } | { t: "closed"; conn: string } | { t: "ready"; email: string };
export type LaptopToRelay = { t: "auth"; token: string } | { t: "pair"; conn: string; msg: PairMsg } | { t: "welcome"; conn: string; welcome: Welcome } | { t: "frame"; conn: string; data: string } | { t: "refuse"; conn: string; why: string };
export type RelayToPhone = { t: "welcome"; welcome: Welcome } | { t: "pair"; msg: PairMsg } | { t: "frame"; data: string } | { t: "refused"; why: string } | { t: "laptop-off"; name: string; lastSeenAt: number | null } | { t: "no-laptop" };
export type PhoneToRelay = { t: "hello"; hello: Hello } | { t: "pair"; msg: PairMsg } | { t: "frame"; data: string };
