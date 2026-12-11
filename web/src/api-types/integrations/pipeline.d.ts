import { type Ask } from "@/engine/judgments";
import { type Loop, type Person, type RawSignal, type Store } from "@/engine/types";
import { daemonKnown, recall } from "./imprint";
export declare function draftImportant(store: Store, open: {
    loop: Loop;
    person: Person;
}[], look?: typeof recall, connected?: typeof daemonKnown, ask?: Ask | null): Promise<void>;
export declare function openOrClose(store: Store, last: RawSignal, open: {
    loop: Loop;
    person: Person;
}[]): void;
/** Sort the open conversations again (and draft what matters): after "Sort and draft" is switched on, or the sorter changed. */
export declare function resortOpen(store: Store): Promise<void>;
export declare function finishPull(store: Store, open: {
    loop: Loop;
    person: Person;
}[], what: string): Promise<void>;
