// End-to-end encryption between the inbox on the owner's laptop and their phones, through a relay
// that only ever sees ciphertext. Same code in the laptop's backend (Node) and on the website
// (browser): audited pure-JS primitives (@noble) and Argon2id (hash-wasm).
//
// THE INBOX KEY (Bitwarden-style)
//   The laptop makes a random 32-byte inbox key S. It never leaves the laptop unwrapped.
//   The owner's inbox password P -> Argon2id(P, salt; 64 MiB, 3 passes, 1 lane) -> 32-byte KP.
//   wrapped = AES-256-GCM(KP, nonce, S, aad "ainbox inbox key v1"): only this goes to our server.
//   A phone gets `wrapped` after signing in, asks P once, unwraps S and keeps it.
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
// Weak passwords can be guessed offline by whoever holds `wrapped` (us): passwordProblem() sets a floor.
import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { argon2id } from "hash-wasm";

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

// ---- the inbox key and the password

export const KEY_BYTES = 32;

export function newInboxKey(): Uint8Array {
  return randomBytes(KEY_BYTES);
}

/** A short public name for one version of the key (it changes when a phone is removed). */
export function keyIdOf(key: Uint8Array): string {
  return [...sha256(join("ainbox key id", key)).subarray(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export interface WrappedKey {
  v: 1;
  kdf: "argon2id";
  salt: string;
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  nonce: string;
  ct: string;
  keyId: string;
}

export interface KdfParams {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}
export const DEFAULT_KDF: KdfParams = { memoryKiB: 64 * 1024, iterations: 3, parallelism: 1 };
const WRAP_AAD = utf8("ainbox inbox key v1");

export class WrongPassword extends Error {
  constructor() {
    super("Wrong inbox password");
    this.name = "WrongPassword";
  }
}

/** The key from the password (Argon2id). Kept by the laptop so it can wrap a new inbox key without asking again. */
export async function passwordKey(password: string, salt: Uint8Array, p: KdfParams = DEFAULT_KDF): Promise<Uint8Array> {
  return argon2id({ password: password.normalize("NFKC"), salt, memorySize: p.memoryKiB, iterations: p.iterations, parallelism: p.parallelism, hashLength: 32, outputType: "binary" });
}

export function wrapWith(pk: Uint8Array, salt: Uint8Array, p: KdfParams, key: Uint8Array): WrappedKey {
  const nonce = randomBytes(12);
  return { v: 1, kdf: "argon2id", salt: toB64(salt), ...p, nonce: toB64(nonce), ct: toB64(gcm(pk, nonce, WRAP_AAD).encrypt(key)), keyId: keyIdOf(key) };
}

/** Wrap the inbox key with the password: a new salt, the default cost. Returns the password key too, for later rewraps. */
export async function wrapKey(key: Uint8Array, password: string, p: KdfParams = DEFAULT_KDF): Promise<{ wrapped: WrappedKey; pk: Uint8Array; salt: Uint8Array }> {
  const salt = randomBytes(16);
  const pk = await passwordKey(password, salt, p);
  return { wrapped: wrapWith(pk, salt, p, key), pk, salt };
}

export async function unwrapKey(w: WrappedKey, password: string): Promise<Uint8Array> {
  if (w.v !== 1 || w.kdf !== "argon2id") throw new Error("This inbox key comes from a newer version of Imprint");
  const pk = await passwordKey(password, fromB64(w.salt), w);
  let key: Uint8Array;
  try {
    key = gcm(pk, fromB64(w.nonce), WRAP_AAD).decrypt(fromB64(w.ct));
  } catch {
    throw new WrongPassword();
  }
  if (keyIdOf(key) !== w.keyId) throw new WrongPassword();
  return key;
}

/** What a new inbox password must look like; null when fine. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return "Use at least 12 characters (a few words work well)";
  if (pw.length > 256) return "That password is too long";
  if (new Set(pw).size < 6) return "Use more different characters";
  if (/^(.)\1+$/.test(pw) || /^(0123456789|1234567890|abcdefghijk|password|qwerty)/i.test(pw)) return "That one is too easy to guess";
  return null;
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

export type RelayToLaptop = { t: "hello"; conn: string; hello: Hello } | { t: "frame"; conn: string; data: string } | { t: "closed"; conn: string } | { t: "ready"; email: string };
export type LaptopToRelay = { t: "auth"; token: string } | { t: "welcome"; conn: string; welcome: Welcome } | { t: "frame"; conn: string; data: string } | { t: "refuse"; conn: string; why: string };
export type RelayToPhone = { t: "welcome"; welcome: Welcome } | { t: "frame"; data: string } | { t: "refused"; why: string } | { t: "laptop-off"; name: string; lastSeenAt: number | null } | { t: "no-laptop" };
export type PhoneToRelay = { t: "hello"; hello: Hello } | { t: "frame"; data: string };
