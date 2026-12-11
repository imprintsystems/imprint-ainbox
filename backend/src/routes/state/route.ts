import { saveStore } from "@/db/persist";
import { db } from "@/db/store";
import { daemonUrl } from "@/integrations/imprint";
import { runTimers, settleHandoffs } from "@/engine/executor";
import { snapshot } from "@/engine/view";
import { gmailConnected } from "@/integrations/gmail";
import { syncGmail } from "@/integrations/gmail-sync";
import { slackConnected, syncSlack } from "@/integrations/slack";

// WhatsApp and LinkedIn arrive continuously through the Matrix sync loop (server.ts); Gmail and Slack
// are also pulled in the background, and once more here so an open page sees fresh mail.
export async function GET() {
  const store = db();
  const syncs = [gmailConnected() && syncGmail(store), slackConnected() && syncSlack(store)].filter((p): p is Promise<void> => !!p);
  if (syncs.length) await Promise.race([Promise.all(syncs), new Promise((r) => setTimeout(r, 4000))]);
  runTimers(store);
  settleHandoffs(store);
  await daemonUrl();
  saveStore(store);
  return Response.json(snapshot(store));
}
