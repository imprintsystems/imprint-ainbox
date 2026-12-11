import type { Channel, Store } from "@/engine/types";
export declare function deliver(store: Store, item: {
    channel: Channel;
    to: string;
    summary: string;
}, live: () => Promise<void>, opts?: {
    simulate?: boolean;
}): Promise<void>;
