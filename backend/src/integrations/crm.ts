import { assertWorkScope } from "@/db/guards";
import { shareCrm } from "@/engine/links";
import { log } from "@/db/store";
import type { CrmPayload, CrmRecord, Person, Store } from "@/engine/types";
import { deliver } from "./outbound";

export interface CrmAdapter {
  name: "attio" | "hubspot";
  read(store: Store, person: Person): CrmRecord | null;
  apply(store: Store, person: Person, diff: CrmPayload): Promise<CrmRecord>;
  restore(store: Store, person: Person, previous: CrmRecord): void;
}

export const attio: CrmAdapter = {
  name: "attio",
  read(store, person) {
    assertWorkScope(store, person, "CRM read");
    return person.crmRecordId ? (store.crm[person.crmRecordId] ?? null) : null;
  },
  async apply(store, person, diff) {
    assertWorkScope(store, person, "CRM write");
    const record = store.crm[diff.recordId] ?? { id: diff.recordId, name: diff.recordName, fields: {}, notes: [] };
    const previous = structuredClone(record);
    await deliver(store, { channel: "attio", to: diff.recordName, summary: diff.changes.map((c) => `${c.field}: ${c.to}`).join(", ") }, async () => {
      throw new Error("Live Attio writes are not wired in the prototype");
    });
    for (const c of diff.changes) record.fields[c.field] = c.to;
    if (diff.note) record.notes.unshift(diff.note);
    store.crm[diff.recordId] = record;
    person.crmRecordId = diff.recordId;
    shareCrm(store, person);
    log(store, "execute", `Attio: ${diff.recordName} updated`);
    return previous;
  },
  restore(store, person, previous) {
    assertWorkScope(store, person, "CRM restore");
    store.crm[previous.id] = previous;
  },
};
