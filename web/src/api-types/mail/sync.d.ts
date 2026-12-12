import type { FetchMessageObject, ListResponse } from "imapflow";
import { type MailAccount, type StoredMessage } from "@/db/gmail-db";
import type { Store } from "@/engine/types";
export declare const CHECK_EVERY_MS = 10000;
/** Check every connected mailbox (each at most every CHECK_EVERY_MS unless forced or the server signalled new mail). */
export declare function syncGmail(store: Store, force?: boolean): Promise<void>;
/** The folders read, the one watched for new mail first. Exported for tests. */
export declare function readable(list: ListResponse[], gmail: boolean): ListResponse[];
/** `uidValidity` is part of a message's id only when it has no Message-ID (rare). Exported for tests. */
export declare function toStored(acc: MailAccount, f: ListResponse, uidValidity: string, m: FetchMessageObject, text: string, categories: string[], gmail: boolean): StoredMessage;
/** Threads -> the engine: the last 14 days of real conversations (bulk and automatic mail skipped). Exported for tests. */
export declare function feedThreads(store: Store, account: string, threadIds: string[], what: string): Promise<void>;
export declare function importAll(store: Store, acc: MailAccount): Promise<void>;
/** The inbox's emails that have files the engine store doesn't show yet: they get them. */
export declare function showMailMedia(store: Store): number;
/** Stop everything for a mailbox (disconnect). */
export declare function stopAccount(account: string): Promise<void>;
/** For tests: close every connection and forget the timers (what is saved in the tables stays). */
export declare function resetMailRuns(): Promise<void>;
/** For tests: the imports and checks running now, settled. */
export declare function mailSettled(): Promise<void>;
