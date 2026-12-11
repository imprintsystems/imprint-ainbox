import { BACKTEST_STEPS, runBacktest } from "@/engine/backtest";

export const dynamic = "force-dynamic";

export function POST() {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      for (const step of BACKTEST_STEPS) {
        send({ step });
        await new Promise((r) => setTimeout(r, 700));
      }
      const store = await runBacktest();
      send({ done: true, cards: store.loops.filter((l) => l.state === "ready").length });
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}
