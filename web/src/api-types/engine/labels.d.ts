import type { Loop, Person, Store, UserLabel } from "./types";
export type SystemLabel = "needs_reply" | "important" | "work" | "personal" | "pitch" | "intro" | "waiting" | "bulk";
export interface LabelView {
    id: string;
    name: string;
    system: boolean;
}
export declare const SYSTEM_LABELS: LabelView[];
export declare const isSystemLabel: (labelId: string) => labelId is SystemLabel;
/** The built-in labels that fit this chat, before the owner's own changes. */
export declare function autoLabels(store: Store, person: Person, loop: Loop | null, t?: number): SystemLabel[];
/** The labels a chat shows: built-in ones the owner didn't take off, plus the ones they added. */
export declare function labelsOf(store: Store, person: Person, loop: Loop | null, t?: number): string[];
export declare function allLabels(store: Store): LabelView[];
export declare function createLabel(store: Store, name: unknown): UserLabel;
export declare function renameLabel(store: Store, labelId: unknown, name: unknown): UserLabel;
export declare function deleteLabel(store: Store, labelId: unknown): void;
/** The owner adds (on) or takes off (off) a label on one chat. */
export declare function setLabel(store: Store, person: Person, labelId: unknown, on: boolean): void;
