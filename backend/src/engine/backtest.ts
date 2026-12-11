import { emptyStore, log, replaceStore } from "@/db/store";
import { backtestSignals, seedWorkspace } from "./fixtures";
import { settle } from "./executor";
import { ingest } from "./stitcher";
import type { Store } from "./types";

export const BACKTEST_STEPS = [
  "Reading 14 days of sent mail",
  "Reading your recent Granola calls",
  "Matching people across Gmail, WhatsApp and LinkedIn",
  "Learning how you reply",
  "Finding dropped promises",
  "Checking your calendar for today",
];

export async function runBacktest(): Promise<Store> {
  const store = emptyStore();
  seedWorkspace(store);
  for (const s of backtestSignals(Date.now())) ingest(store, s);
  await settle();
  store.onboarded = true;
  const ready = store.loops.filter((l) => l.state === "ready").length;
  log(store, "ingest", `Backtest finished: ${ready} cards in Ready`);
  replaceStore(store);
  return store;
}
