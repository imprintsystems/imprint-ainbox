import type { Store } from "@/engine/types";
import { type Own, type RoomCache } from "./rooms";
/** Photos from the rooms onto people and group authors. Returns whether anything changed. */
export declare function applyAvatars(store: Store, rooms: Record<string, RoomCache>, server: string, own: Own): boolean;
/** Whom to look up in their global profile: DM contacts and the people writing in groups, without a photo yet. */
export declare function wantedProfiles(store: Store, rooms: Record<string, RoomCache>, server: string, own: Own): string[];
