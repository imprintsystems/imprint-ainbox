import { type MailAccount } from "@/db/gmail-db";
import type { Store } from "@/engine/types";
export declare const labelName: (labelId: string) => string;
/** The owner's own labels: folders that are neither Gmail's system ones nor INBOX. */
export declare function gmailLabelNames(acc: MailAccount): Promise<{
    id: string;
    name: string;
}[]>;
export interface LabelWriter {
    write(id: string, labelId: string, present: boolean): Promise<"written" | "gone">;
    close(): Promise<void>;
}
/** One connection for a batch of label changes on one Gmail account, in All Mail. */
export declare function labelWriter(store: Store, account: string): Promise<LabelWriter | null>;
