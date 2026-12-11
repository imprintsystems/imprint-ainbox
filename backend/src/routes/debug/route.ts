import { db, emptyStore, liveStore, log, now, replaceStore } from "@/db/store";
import { runTimers } from "@/engine/executor";
import { SIMULATIONS } from "@/engine/fixtures";
import { patternFor, predict, score } from "@/engine/shadow";
import { ingest } from "@/engine/stitcher";
import type { CrmPayload } from "@/engine/types";
import { respond } from "../http";

export async function POST(req: Request) {
  const body = await req.json();
  return respond(() => {
    if (body.op === "reset") {
      replaceStore(process.env.BEEPER_TOKEN ? liveStore() : emptyStore());
      return;
    }
    const store = db();
    const sim = SIMULATIONS.find((s) => s.key === body.key);
    if (!sim) throw new Error("Unknown simulation");
    store.simulationsRun.push(sim.key);
    if (sim.signals) {
      const outcomes = sim.signals(now(store)).map((s) => ingest(store, s).outcome);
      return { outcomes };
    }
    if (sim.key === "advance_3d") {
      store.clockOffsetMs += 3 * 86_400_000 + 3_600_000;
      log(store, "timer", "Clock moved forward 3 days");
      runTimers(store);
      return;
    }
    if (sim.key === "lea_self_log") {
      const lea = store.people.find((p) => p.displayName === "Lea Fischer");
      const pattern = lea && patternFor(store, "crm_log_after_granola", lea.scope);
      if (!lea || !pattern) throw new Error("Lea or pattern missing");
      const actual: CrmPayload = {
        crm: "attio",
        recordId: "att_oakline",
        recordName: "Oakline",
        changes: [
          { field: "Stage", from: "Discovery", to: "Qualified" },
          { field: "Next step", from: "-", to: "Pilot outline in January" },
        ],
      };
      const pending = store.shadowPredictions.some((p) => p.patternId === pattern.id && p.personId === lea.id && p.matched === undefined);
      if (!pending) predict(store, pattern, lea, actual);
      score(store, pattern, lea, "crm_update", actual);
      const rec = store.crm.att_oakline;
      for (const c of actual.changes) rec.fields[c.field] = c.to;
      for (const loop of store.loops.filter((l) => l.personId === lea.id && l.state === "ready")) {
        loop.state = "dismissed";
        log(store, "execute", "Closed Oakline card: you already did it in Attio");
      }
      return;
    }
  });
}
