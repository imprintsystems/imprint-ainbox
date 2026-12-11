import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/claude", () => ({ complete: vi.fn(async () => null) }));
vi.mock("@/integrations/imprint", () => ({ daemonKnown: () => false, daemonUrl: async () => null, writingContext: async () => null, recall: async () => [], addRule: async () => false }));

const { confidentRead, readAsk } = await import("./asks");
const { emptyStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { importanceOf } = await import("./importance");
const { judge } = await import("./judgments");
type Ask = import("./judgments").Ask;

describe("patterns in more languages", () => {
  it.each([
    ["Tu peux m'envoyer le deck ?", "asks for a document"],
    ["Envoie-moi la présentation stp", "asks for a document"],
    ["Quel est le prix pour 10 licences ?", "asks about money"],
    ["Tu es dispo jeudi pour un call ?", "asks about a date"],
    ["On valide la version finale ?", "asks for a decision"],
    ["¿Me puedes enviar el contrato?", "asks for a document"],
    ["Puoi mandarmi il preventivo?", "asks about money"],
    ["Kannst du mir die Rechnung schicken?", "asks about money"],
  ])("%s -> %s", (text, label) => {
    expect(readAsk([text])).toMatchObject({ key: "ask", label });
  });

  it.each(["mdr", "ahahah", "👍", "https://example.com/x"])("%s is small talk / a reaction", (text) => {
    expect(readAsk([text])?.key).toBe("low_signal");
  });
});

describe("when the patterns are sure enough to skip TypeSafe", () => {
  it("reactions, laughs and links", () => {
    expect(confidentRead(["👍👍"])).toMatchObject({ key: "low_signal" });
    expect(confidentRead(["mdr", "https://x.y/z"])).toMatchObject({ key: "low_signal" });
  });

  it("a real question about money, a date, a document or a decision", () => {
    expect(confidentRead(["Tu peux m'envoyer le devis ?"])).toMatchObject({ key: "ask", label: "asks about money" });
  });

  it.each([
    "Je voulais savoir si ça t'intéresse",
    "Merci pour hier, c'était top",
    "Can you help?",
    "Envoie-moi le deck stp",
  ])("not sure: %s", (text) => {
    expect(confidentRead([text])).toBeNull();
  });
});

describe("TypeSafe is asked only when needed", () => {
  let store: ReturnType<typeof emptyStore>;
  let n = 0;
  let calls = 0;
  const ask: Ask = async () => {
    calls++;
    const noul = (v: number) => ({ type: "noul" as const, noul: v });
    return { asks: noul(0.9), work: noul(0.95), bulk: noul(0.05), small_talk: noul(0.1), promise: noul(0.1), urgency: { type: "score" as const, score: 0.5, probabilities: {} }, kind: { type: "choice" as const, choice: "customer", probabilities: { customer: 0.8 } }, kind_fits: noul(0.9) };
  };
  const say = (text: string, dir: "inbound" | "outbound" = "inbound") =>
    ingest(store, { channel: "whatsapp", direction: dir, externalId: `a${n++}`, occurredAt: Date.now() - 60_000 + n, text, from: { name: "Claire Martin", phone: "+33612345678" } });
  const claire = () => store.people[0];

  beforeEach(() => {
    store = emptyStore();
    store.owner = { name: "Emmanuel", email: "", company: "", profileMd: "", role: "founder" };
    calls = 0;
  });

  it("a reaction never goes out", async () => {
    say("👍");
    expect((await judge(store, claire(), ask))?.by).toBe("patterns");
    expect(calls).toBe(0);
  });

  it("first contact goes to TypeSafe even with a clear question; later clear questions don't, and keep what TypeSafe said", async () => {
    say("Tu peux m'envoyer le devis ?");
    expect((await judge(store, claire(), ask))?.by).toBeUndefined();
    expect(calls).toBe(1);
    expect(claire().scope).toBe("work");
    say("Merci !", "outbound");
    say("Et le contrat, tu l'envoies quand ?");
    const j = await judge(store, claire(), ask);
    expect(calls).toBe(1);
    expect(j).toMatchObject({ by: "patterns", asks: "yes", kind: "customer", work: "yes" });
    expect(importanceOf(store, claire(), store.loops.find((l) => l.personId === claire().id)).reason).toMatch(/customer/i);
  });

  it("an unclear message goes to TypeSafe", async () => {
    say("Tu peux m'envoyer le devis ?");
    await judge(store, claire(), ask);
    say("Merci", "outbound");
    say("Je voulais savoir si ça t'intéresse toujours");
    await judge(store, claire(), ask);
    expect(calls).toBe(2);
  });
});
