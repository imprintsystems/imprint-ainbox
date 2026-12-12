import type { Person, Store } from "./types";
export declare const notWatched: (p: Person) => boolean;
export declare class NotWatched extends Error {
    constructor(what: string);
}
export declare function setWatched(store: Store, person: Person, on: boolean): void;
