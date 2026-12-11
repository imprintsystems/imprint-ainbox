import { DatabaseSync } from "node:sqlite";
import type { Store } from "@/engine/types";
export declare function dataDir(): string;
export declare function dbPath(): string;
/** Where the single Gmail sign-in lived before several accounts: read once and migrated (gmail-db.ts). */
export declare function gmailTokenPath(): string;
/** Off in tests (no DATA_DIR) and with IMPRINT_PERSIST=false. */
export declare function persistEnabled(): boolean;
export declare function sqlite(): DatabaseSync;
export declare function kvGet<T>(key: string): T | null;
export declare function kvSet(key: string, value: unknown): void;
export declare function loadStore(): Store | null;
export declare function saveStoreNow(store: Store): void;
export declare function saveStore(store: Store): void;
/** Write a pending save at once (shutdown). */
export declare function flushStore(store: Store): void;
