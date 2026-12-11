import { describe, expect, it, vi } from "vitest";

// The real mock driver (IMPRINT_CLAUDE=mock), as the browser test runs it: a rough note comes back written out, its points kept.
vi.mock("@/integrations/imprint", () => ({
  daemonKnown: () => false,
  daemonUrl: async () => null,
  writingContext: async () => null,
  recall: async () => [],
  addRule: async () => false,
}));

const { emptyStore } = await import("@/db/store");
const { ingest } = await import("./stitcher");
const { assist } = await import("./assist");

describe("Draft reply with a rough note (mock driver)", () => {
  it("keeps every point of the note, and drafts as before when the box is empty", async () => {
    vi.stubEnv("IMPRINT_CLAUDE", "mock");
    const store = emptyStore();
    ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "m1", occurredAt: Date.now() - 60_000, text: "Passt Donnerstag? Und schickst du mir die Zahlen?", from: { name: "Jonas Weber", phone: "+41790000002" } });
    const p = store.people.find((x) => x.displayName === "Jonas Weber")!;
    const note = await assist(store, p, "draft", { intent: "ja passt, donnerstag geht, zahlen kommen heute abend" });
    expect(note).toMatchObject({ action: "draft", fromIntent: true });
    const text = (note as { text: string }).text.toLowerCase();
    for (const point of ["ja passt", "donnerstag geht", "zahlen kommen heute abend"]) expect(text).toContain(point);
    const plain = await assist(store, p, "draft");
    expect(plain).toMatchObject({ fromIntent: false });
    expect((plain as { text: string }).text).toContain("Passt Donnerstag");
    expect(store.outbox).toHaveLength(0);
    vi.unstubAllEnvs();
  });
});
