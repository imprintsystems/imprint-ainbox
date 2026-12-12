import { describe, expect, it } from "vitest";
import { BadHandshake, codeProblem, fromB64, keyIdOf, laptopPair, laptopWelcome, newInboxKey, phoneHello, phonePair, toB64, WrongCode } from "./index";

describe("pairing a phone with the 6-digit code", () => {
  const pair = (laptopCode: string, phoneCode: string, key = newInboxKey()) => {
    const phone = phonePair(phoneCode, "iPhone · Safari");
    const laptop = laptopPair(laptopCode, phone.hello);
    const proof = phone.proof(laptop.reply);
    const ok = laptop.check(proof);
    return { phone, laptop, proof, ok, key, done: ok ? laptop.done(key) : null };
  };

  it("the right code: the laptop sees the proof, then hands the inbox key over, which only the phone opens", () => {
    const { ok, done, phone, key, laptop } = pair("482913", "482913");
    expect(ok).toBe(true);
    expect(laptop.label).toBe("iPhone · Safari");
    expect(phone.finish(done!)).toEqual(key);
    expect(JSON.stringify(done)).not.toContain(toB64(key));
  });

  it("a wrong code: the laptop refuses, and gives nothing that holds the key", () => {
    const { ok, laptop } = pair("482913", "482914");
    expect(ok).toBe(false);
    expect(() => laptop.done(newInboxKey())).toThrow(WrongCode);
  });

  it("the code never travels, and the same code gives different messages each time", () => {
    const a = pair("111111", "111111");
    const b = pair("111111", "111111");
    const wire = JSON.stringify([a.phone.hello, a.laptop.reply, a.proof, a.done]);
    expect(wire).not.toContain("111111");
    expect(a.phone.hello.y).not.toBe(b.phone.hello.y);
    expect(a.laptop.reply.y).not.toBe(b.laptop.reply.y);
  });

  it("a relay in the middle without the code can't pose as the laptop", () => {
    // The relay answers the phone itself, guessing a code: the phone sends its proof, but the relay's
    // "done" doesn't carry the mac only the real laptop can make.
    const phone = phonePair("482913", "iPhone");
    const fake = laptopPair("000000", phone.hello);
    const proof = phone.proof(fake.reply);
    expect(fake.check(proof)).toBe(false);
    const forged = laptopPair("000000", { ...phone.hello });
    forged.check({ step: "proof", v: 1, sid: phone.hello.sid, mac: toB64(new Uint8Array(32)) });
    expect(() => phone.finish({ step: "done", v: 1, sid: phone.hello.sid, mac: toB64(new Uint8Array(32)), box: toB64(new Uint8Array(60)), keyId: "x" })).toThrow(WrongCode);
  });

  it("a changed reply or done is refused", () => {
    const { phone, done } = pair("482913", "482913");
    const box = fromB64(done!.box);
    box[20] ^= 1;
    expect(() => phone.finish({ ...done!, box: toB64(box) })).toThrow(WrongCode);
    const other = phonePair("482913", "iPhone");
    expect(() => other.proof({ step: "reply", v: 1, sid: "another", y: phone.hello.y })).toThrow(BadHandshake);
    expect(() => laptopPair("482913", { ...other.hello, y: toB64(new Uint8Array(32)) })).toThrow(BadHandshake);
  });

  it.each([
    ["six digits", "000000", null],
    ["five", "12345", /6 digits/],
    ["letters", "12a456", /6 digits/],
    ["seven", "1234567", /6 digits/],
  ])("code: %s", (_n, code, want) => {
    const p = codeProblem(code);
    if (want) expect(p).toMatch(want);
    else expect(p).toBeNull();
  });

  it("the paired key opens sessions as before", () => {
    const { phone, done, key } = pair("482913", "482913");
    const got = phone.finish(done!);
    const p = phoneHello(got, "iPhone");
    const l = laptopWelcome(key, p.hello);
    const s = p.finish(l.welcome);
    expect(l.session.open(s.seal({ hi: 1 }))).toEqual({ hi: 1 });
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
