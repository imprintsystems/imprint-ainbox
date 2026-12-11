import { isDryRun } from "@/db/guards";
import { now } from "@/db/store";
import type { Channel, Store } from "@/engine/types";

export async function deliver(
  store: Store,
  item: { channel: Channel; to: string; summary: string },
  live: () => Promise<void>,
  opts: { simulate?: boolean } = {},
) {
  const dryRun = isDryRun() || !!opts.simulate;
  if (!dryRun) await live();
  store.outbox.unshift({ ...item, at: now(store), dryRun });
}
