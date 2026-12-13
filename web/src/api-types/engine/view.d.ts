import { loginView } from "@/bridges/login";
import type { Artifact, Channel, Loop, Person, Receipt, Signal, Store } from "./types";
export type Category = "work" | "personal" | "updates";
export interface ChatMeta {
    category: Category;
    unread: boolean;
    snoozed: boolean;
    archived: boolean;
    /** No AI on this conversation (engine/watch.ts); `watch` is the owner's own choice if they made one. */
    notWatched: boolean;
    watch?: "on" | "off";
    mutedRemote: boolean;
    important: boolean;
    reason: string;
    reasonBy: "you" | "imprint";
    inGmail: boolean;
    /** The same person's other conversations: in the owner's other Gmail accounts, or on other apps (links.ts). */
    linked: {
        id: string;
        account?: string;
        app?: Person["app"];
        displayName: string;
    }[];
    /** Built-in and own label ids on this chat (labels.ts). */
    labels: string[];
}
export interface CardView {
    loop: Loop;
    person: Person;
    artifacts: Artifact[];
    proof: Signal[];
    channels: Channel[];
    receipts: Receipt[];
    meta: ChatMeta;
}
export declare function cardFor(store: Store, personId: string): CardView | null;
export declare function snapshot(store: Store): {
    now: number;
    onboarded: boolean;
    owner: import("./types").Owner;
    ready: CardView[];
    more: CardView[];
    waiting: CardView[];
    chats: CardView[];
    jobs: import("./jobs").JobView[];
    receipts: {
        person: Person | undefined;
        id: string;
        loopId: string;
        personId: string;
        artifactId: string;
        patternKey: string;
        text: string;
        at: number;
        undone: boolean;
    }[];
    lenses: import("./types").Lens[];
    neverRules: import("./types").NeverRule[];
    accounts: import("./types").ConnectedAccount[];
    examples: import("./types").ExampleArtifact[];
    patterns: import("./types").ShadowPattern[];
    precedents: import("./types").Precedent[];
    debug: import("./types").DebugEvent[];
    outbox: import("./types").OutboxItem[];
    crm: Record<string, import("./types").CrmRecord>;
    simulationsRun: string[];
    followups: {
        person: string;
        id: string;
        personId: string;
        kind: "promise" | "waiting";
        title: string;
        quote: string;
        signalId: string;
        saidAt: number;
        dueAt: number;
        doneAt?: number;
        surfacedLoopId?: string;
    }[];
    sampleOn: boolean;
    live: boolean;
    /** Photos of the people writing in group chats, by Signal.authorId (GET /api/media?avatar=1). */
    avatars: Record<string, string>;
    /** WhatsApp group authors known only by their number: the name they set for themselves, by Signal.authorId. */
    aliases: Record<string, string>;
    imprintConnected: boolean | null;
    gmail: {
        accounts: {
            labels: {
                on: false;
                learned?: undefined;
                labels?: undefined;
                trainedAt?: undefined;
                error?: undefined;
                writes?: undefined;
            } | {
                on: true;
                learned: number;
                labels: number;
                trainedAt: number | undefined;
                error: string | undefined;
                writes: {
                    pending: number;
                    failed: number;
                    written: number;
                };
            };
            email: string;
            name: string;
            provider: "gmail" | "imap";
            server: string;
            auth: "password" | "google";
            expired: boolean;
            error?: string;
            lastSyncAt?: number;
            import: {
                done: boolean;
                imported: number;
                total?: number;
            };
            canLabel: boolean;
        }[];
        configured: boolean;
        googleSignIn: boolean;
        connected: boolean;
        email: string;
        lastSyncAt: number | undefined;
        error: string | undefined;
        expired: boolean;
    };
    gmailSends: {
        body: string | undefined;
        personName: string;
        id: string;
        personId: string;
        loopId?: string;
        artifactId: string;
        account: string;
        to: string;
        subject?: string;
        pressedAt: number;
        sendAt: number;
        state: "pending" | "sending" | "sent" | "cancelled" | "failed";
        error?: string;
        sentAt?: number;
    }[];
    phoneAlerts: {
        at: number;
        label: string;
        seen?: boolean;
    }[];
    accountStep: "email" | "account" | null;
    slack: {
        configured: boolean;
        connected: boolean;
        email: string | null;
        lastSyncAt: number | undefined;
        error: string | undefined;
        expired: boolean;
        viaRelay: boolean;
    };
    bridges: {
        configured: true;
        whatsapp: ReturnType<typeof loginView>;
        linkedin: ReturnType<typeof loginView>;
        importing: {
            whatsapp: boolean;
            linkedin: boolean;
        };
        lastSyncAt: number;
        error: undefined;
        rooms: undefined;
        chats: undefined;
    } | {
        configured: false;
        whatsapp?: undefined;
        linkedin?: undefined;
        importing?: undefined;
        lastSyncAt?: undefined;
        error?: undefined;
        rooms?: undefined;
        chats?: undefined;
    } | {
        configured: true;
        whatsapp: import("@/bridges/login").LoginView;
        linkedin: import("@/bridges/login").LoginView;
        importing: {
            whatsapp: boolean;
            linkedin: boolean;
        };
        lastSyncAt: number | undefined;
        error: string | undefined;
        rooms: number;
        chats: number;
    };
    setup: {
        sorting: import("./judgments").SortingMode;
        drafts: "off" | "mock" | "subscription" | "codex" | "local" | "api";
        testMode: boolean;
        demo: boolean;
    };
    importanceLearned: Partial<Record<import("./importance").SignalKey, number>>;
    labels: import("./labels").LabelView[];
    savedFilters: import("./types").SavedFilter[];
};
export type Snapshot = ReturnType<typeof snapshot>;
