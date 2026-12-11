import type { CrmPayload, CrmRecord, Person, Store } from "@/engine/types";
export interface CrmAdapter {
    name: "attio" | "hubspot";
    read(store: Store, person: Person): CrmRecord | null;
    apply(store: Store, person: Person, diff: CrmPayload): Promise<CrmRecord>;
    restore(store: Store, person: Person, previous: CrmRecord): void;
}
export declare const attio: CrmAdapter;
