import { db } from "@/db/store";
import { ingest } from "@/engine/stitcher";
import type { RawSignal } from "@/engine/types";
import { respond } from "../../http";

// Push one signal into the engine (debug page, sample scenarios). Behind the backend's secret like every route.
export async function POST(req: Request) {
  const body = await req.json();
  return respond(() => {
    const signal = body as RawSignal;
    if (!signal.channel || !signal.externalId) throw new Error("Not a signal");
    return { outcome: ingest(db(), signal).outcome };
  });
}
