import { beforeEach, describe, expect, it } from "vitest";
import { emptyStore } from "@/db/store";
import { dropEchoedSends, ingest } from "./stitcher";
import type { Store } from "./types";

let store: Store;
const now = Date.now();

function erik() {
  ingest(store, { channel: "whatsapp", direction: "inbound", externalId: "matrix-$in1", occurredAt: now - 60_000, text: "Quick sync?", from: { name: "Erik", phone: "+41790000001" } });
  return store.people.find((p) => p.displayName === "Erik")!;
}
/** What sendOwn records the moment the owner presses Send. */
function sentFromImprint(personId: string, text: string, at = now) {
  store.signals.push({ id: `sig-${at}`, personId, channel: "whatsapp", direction: "outbound", externalId: `sent-art-${at}`, occurredAt: at, rawText: text });
}
const echo = (text: string, at: number, externalId = "matrix-$out1") =>
  ingest(store, { channel: "whatsapp", direction: "outbound", externalId, occurredAt: at, text, from: { name: "Erik", phone: "+41790000001" } });
const outbound = () => store.signals.filter((s) => s.direction === "outbound");

beforeEach(() => {
  store = emptyStore();
  store.chatRoutes = {};
});

describe("a message sent from Imprint", () => {
  it("shows once when the chat sends its own copy back, under the chat's id", () => {
    const p = erik();
    sentFromImprint(p.id, "Sounds good.\nLet me know when you are free.");
    expect(echo("Sounds good. Let me know when you are free. ", now + 2_000).outcome).toBe("duplicate");
    expect(outbound()).toHaveLength(1);
    expect(outbound()[0].externalId).toBe("matrix-$out1");
    expect(echo("Sounds good. Let me know when you are free.", now + 2_000).outcome).toBe("duplicate");
  });

  it("the same words sent again later, or from the phone, are a new message", () => {
    const p = erik();
    sentFromImprint(p.id, "ok");
    echo("ok", now + 1_000);
    expect(echo("ok", now + 60_000, "matrix-$out2").outcome).not.toBe("duplicate");
    expect(outbound()).toHaveLength(2);
  });

  it("copies recorded twice before this fix are cleaned up once", () => {
    const p = erik();
    sentFromImprint(p.id, "See you Tuesday");
    store.signals.push({ id: "sig-echo", personId: p.id, channel: "whatsapp", direction: "outbound", externalId: "matrix-$old", occurredAt: now + 3_000, rawText: "See you Tuesday" });
    expect(dropEchoedSends(store)).toBe(1);
    expect(outbound().map((s) => s.externalId)).toEqual(["matrix-$old"]);
    expect(dropEchoedSends(store)).toBe(0);
  });
});
