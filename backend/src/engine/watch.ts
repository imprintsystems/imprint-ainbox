// "Not watched" conversations: no AI does anything on them, only patterns and what runs here (the
// owner can still press Draft). The owner's choice wins; without one, a chat muted in the app (WhatsApp)
// is not watched.
import { log } from "@/db/store";
import type { Person, Store } from "./types";

export const notWatched = (p: Person): boolean => p.watch === "off" || (p.watch !== "on" && !!p.mutedRemote);

export class NotWatched extends Error {
  constructor(what: string) {
    super(`${what}: this conversation is not watched, so no AI works on it. Turn watching on first.`);
    this.name = "NotWatched";
  }
}

export function setWatched(store: Store, person: Person, on: boolean) {
  person.watch = on ? "on" : "off";
  // What a model said about this conversation no longer counts: patterns sort it from now on.
  if (!on) person.judgment = undefined;
  log(store, "never_drop", `${person.displayName}: ${on ? "watched" : "not watched (no AI)"}`);
}
