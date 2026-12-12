// The computer's side of pairing a phone with the 6-digit code, through a fake relay socket: the right
// code hands the inbox key over, a wrong one warns the owner, one attempt every 30 s from anyone (also
// after a restart), and an attempt left unfinished counts as a wrong code.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { phonePair, type PairMsg } from "@ainbox/remote";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "imprint-remote-"));
process.env.DATA_DIR = dir;
process.env.AINBOX_APP_TOKEN = "app-token";

const remote = await import("./remote");

type Out = { t: string; conn?: string; msg?: PairMsg; why?: string };
let sent: Out[];
let alerts: unknown[];
const ws = { send: (s: string) => void sent.push(JSON.parse(s) as Out) } as unknown as WebSocket;
const relay = (m: unknown) => remote.onRelay(ws, JSON.stringify(m));
const last = () => sent[sent.length - 1];

/** One phone pairing on connection `conn`, up to its proof; returns what the laptop answered last. */
async function pairWith(conn: string, code: string) {
  const phone = phonePair(code, "iPhone · Safari");
  await relay({ t: "pair", conn, msg: phone.hello });
  const reply = last();
  if (reply.t !== "pair") return { phone, answer: reply };
  await relay({ t: "pair", conn, msg: phone.proof(reply.msg as never) });
  return { phone, answer: last() };
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-12-12T10:00:00Z") });
  sent = [];
  alerts = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (String(url).endsWith("/api/laptop/alert")) alerts.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  });
  remote.resetRemote();
  await remote.turnOff();
  await remote.setCode("482913");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
afterAll(() => {
  remote.resetRemote();
  rmSync(dir, { recursive: true, force: true });
});

describe("pairing a phone with the code", () => {
  it("only 6 digits are a code", async () => {
    await expect(remote.setCode("12345")).rejects.toThrow(/6 digits/);
    expect(remote.remoteView().hasCode).toBe(true);
  });

  it("the right code: the phone gets the inbox key and is listed; no warning", async () => {
    const { phone, answer } = await pairWith("c1", "482913");
    expect(answer.t).toBe("pair");
    const key = phone.finish(answer.msg as never);
    expect(key).toHaveLength(32);
    expect(remote.remoteView().phones.map((p) => p.label)).toEqual(["iPhone · Safari"]);
    expect(remote.remoteView().alerts).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("a wrong code: refused, warned here and by mail through the service, the key never sent", async () => {
    const { answer } = await pairWith("c1", "000000");
    expect(answer).toMatchObject({ t: "refuse", why: "That's not the code" });
    expect(sent.some((m) => m.t === "pair" && m.msg?.step === "done")).toBe(false);
    expect(remote.remoteView().alerts).toMatchObject([{ label: "iPhone · Safari" }]);
    expect(alerts).toEqual([{ label: "iPhone · Safari" }]);
    remote.seenAlerts();
    expect(remote.remoteView().alerts).toEqual([]);
  });

  it("one attempt every 30 s, from any phone, also after a restart", async () => {
    await pairWith("c1", "000000");
    const second = await pairWith("c2", "482913");
    expect(second.answer).toMatchObject({ t: "refuse", why: "Wait 30 s before trying again" });
    remote.resetRemote(); // the app restarted: the last attempt's time is kept
    vi.advanceTimersByTime(20_000);
    expect((await pairWith("c3", "482913")).answer).toMatchObject({ t: "refuse", why: "Wait 10 s before trying again" });
    vi.advanceTimersByTime(10_000);
    expect((await pairWith("c4", "482913")).answer.t).toBe("pair");
  });

  it("an attempt that never sends its proof counts as a wrong code", async () => {
    const phone = phonePair("123456", "Android phone · Chrome");
    await relay({ t: "pair", conn: "c1", msg: phone.hello });
    expect(last().t).toBe("pair");
    vi.advanceTimersByTime(60_000);
    expect(remote.remoteView().alerts).toMatchObject([{ label: "Android phone · Chrome" }]);
    expect(alerts).toHaveLength(1);
  });

  it("a paired phone opens sessions; after 'sign every phone out' it must pair again", async () => {
    const { phone, answer } = await pairWith("c1", "482913");
    const key = phone.finish(answer.msg as never);
    const { phoneHello } = await import("@ainbox/remote");
    await relay({ t: "hello", conn: "s1", hello: phoneHello(key, "iPhone").hello });
    expect(last().t).toBe("welcome");
    await remote.newKey();
    await relay({ t: "hello", conn: "s2", hello: phoneHello(key, "iPhone").hello });
    expect(last()).toMatchObject({ t: "refuse", why: "This phone isn't paired anymore: type the code again" });
  });

  it("no code yet: pairing is refused without counting an attempt", async () => {
    await remote.turnOff();
    const { answer } = await pairWith("c1", "482913");
    expect(answer).toMatchObject({ t: "refuse", why: "Choose the code on your computer first" });
    expect(alerts).toEqual([]);
  });
});
