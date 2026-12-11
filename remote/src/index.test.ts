import { describe, expect, it } from "vitest";
import { BadHandshake, DEFAULT_KDF, fromB64, keyIdOf, laptopWelcome, newInboxKey, passwordProblem, phoneHello, toB64, unwrapKey, wrapKey, wrapWith, WrongPassword } from "./index";

// Tests use a cheap Argon2id; one test checks the real cost.
const FAST = { memoryKiB: 1024, iterations: 1, parallelism: 1 };

describe("the inbox key and the password", () => {
  it("only the wrapped key leaves the laptop; the password unwraps it on a phone", async () => {
    const key = newInboxKey();
    const { wrapped } = await wrapKey(key, "correct horse battery", FAST);
    const json = JSON.stringify(wrapped);
    expect(json).not.toContain(toB64(key));
    expect(json).not.toContain("correct horse");
    expect(wrapped.keyId).toBe(keyIdOf(key));
    expect(await unwrapKey(wrapped, "correct horse battery")).toEqual(key);
  });

  it("a wrong password, or a changed blob, fails cleanly", async () => {
    const { wrapped } = await wrapKey(newInboxKey(), "correct horse battery", FAST);
    await expect(unwrapKey(wrapped, "correct horse batterY")).rejects.toBeInstanceOf(WrongPassword);
    const ct = fromB64(wrapped.ct);
    ct[0] ^= 1;
    await expect(unwrapKey({ ...wrapped, ct: toB64(ct) }, "correct horse battery")).rejects.toBeInstanceOf(WrongPassword);
    await expect(unwrapKey({ ...wrapped, keyId: "0000000000000000" }, "correct horse battery")).rejects.toBeInstanceOf(WrongPassword);
  });

  it("the laptop rewraps a new key with the password key it kept, without asking the password again", async () => {
    const first = await wrapKey(newInboxKey(), "correct horse battery", FAST);
    const next = newInboxKey();
    const again = wrapWith(first.pk, first.salt, FAST, next);
    expect(await unwrapKey(again, "correct horse battery")).toEqual(next);
  });

  it("costs what Bitwarden's default does (64 MiB, 3 passes), well under a few seconds here", async () => {
    const t = Date.now();
    const { wrapped } = await wrapKey(newInboxKey(), "correct horse battery", DEFAULT_KDF);
    expect(wrapped).toMatchObject({ memoryKiB: 65536, iterations: 3, parallelism: 1 });
    expect(Date.now() - t).toBeLessThan(10_000);
  }, 20_000);

  it.each([
    ["short", "abc123", /12 characters/],
    ["one letter", "aaaaaaaaaaaaaa", /different/],
    ["a classic", "password12345", /easy/],
    ["fine", "four random words here", null],
  ])("password %s", (_n, pw, want) => {
    const p = passwordProblem(pw);
    if (want) expect(p).toMatch(want);
    else expect(p).toBeNull();
  });
});

describe("a session between a phone and the laptop", () => {
  const open = (key = newInboxKey(), phoneKey = key) => {
    const p = phoneHello(phoneKey, "iPhone · Safari");
    const l = laptopWelcome(key, p.hello);
    return { phone: p.finish(l.welcome), laptop: l.session, hello: p.hello };
  };

  it("both sides hold the inbox key: they talk both ways", () => {
    const { phone, laptop } = open();
    expect(laptop.open(phone.seal({ t: "req", id: 1, path: "/api/state" }))).toEqual({ t: "req", id: 1, path: "/api/state" });
    expect(phone.open(laptop.seal({ t: "res", id: 1, status: 200 }))).toEqual({ t: "res", id: 1, status: 200 });
    expect(laptop.open(phone.seal("second"))).toBe("second");
  });

  it("what the relay carries says nothing about the content", () => {
    const { phone } = open();
    const frame = phone.seal({ path: "/api/people/maya/send", body: "Hi Maya, 250k works for us" });
    expect(Buffer.from(fromB64(frame)).toString("latin1")).not.toMatch(/maya|250k|\/api/i);
  });

  it("a phone without the inbox key (or with an old one) is refused by the laptop", () => {
    expect(() => open(newInboxKey(), newInboxKey())).toThrow(BadHandshake);
  });

  it("a laptop without the inbox key (the relay, say) can't pass itself off as the owner's", () => {
    const key = newInboxKey();
    const p = phoneHello(key, "phone");
    // The relay answers the hello itself, with its own key pair but no inbox key.
    const other = newInboxKey();
    const forged = laptopWelcome(other, phoneHello(other, "phone").hello).welcome;
    expect(() => p.finish({ ...forged, sid: p.hello.sid })).toThrow(BadHandshake);
    // Nor can it reuse a real welcome made for another hello.
    const real = laptopWelcome(key, phoneHello(key, "phone").hello).welcome;
    expect(() => p.finish({ ...real, sid: p.hello.sid })).toThrow(BadHandshake);
  });

  it("a changed hello (label, keys) is refused", () => {
    const key = newInboxKey();
    const p = phoneHello(key, "phone");
    expect(() => laptopWelcome(key, { ...p.hello, label: "someone else" })).toThrow(BadHandshake);
  });

  it("replayed, reordered and tampered frames are refused", () => {
    const { phone, laptop } = open();
    const a = phone.seal("a");
    const b = phone.seal("b");
    expect(() => laptop.open(b)).toThrow(/out of order/);
    const s2 = open();
    const x = s2.phone.seal("x");
    expect(s2.laptop.open(x)).toBe("x");
    expect(() => s2.laptop.open(x)).toThrow();
    const y = fromB64(s2.phone.seal("y"));
    y[3] ^= 1;
    expect(() => s2.laptop.open(toB64(y))).toThrow();
    expect(a).not.toBe(b);
  });

  it("a frame from one session doesn't open in another", () => {
    const key = newInboxKey();
    const one = open(key);
    const two = open(key);
    expect(() => two.laptop.open(one.phone.seal("hi"))).toThrow();
  });
});
