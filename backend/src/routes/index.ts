// The routes of imprint-inbox's Next.js app, same paths, mounted in Fastify (server.ts).
import * as connect from "./connect/[bridge]/[action]/route";
import * as contacts from "./contacts/[action]/route";
import * as debug from "./debug/route";
import * as followups from "./followups/[id]/[action]/route";
import * as gmail from "./gmail/[action]/route";
import * as loops from "./loops/[id]/[action]/route";
import * as mcp from "./mcp/route";
import * as media from "./media/route";
import * as chats from "./chats/route";
import * as filters from "./filters/[action]/route";
import * as labels from "./labels/[action]/route";
import * as backtest from "./onboarding/backtest/route";
import * as profile from "./onboarding/profile/route";
import * as people from "./people/[id]/[action]/route";
import * as receipts from "./receipts/[id]/[action]/route";
import * as remote from "./remote/[action]/route";
import * as rules from "./rules/route";
import * as sample from "./sample/route";
import * as settings from "./settings/[action]/route";
import * as slack from "./slack/[action]/route";
import * as state from "./state/route";
import * as webhooks from "./webhooks/[source]/route";

export type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Response | Promise<Response>;
type Module = Partial<Record<"GET" | "POST", unknown>>;

export const ROUTES: [string, Module][] = [
  ["/api/chats", chats],
  ["/api/connect/:bridge/:action", connect],
  ["/api/contacts/:action", contacts],
  ["/api/debug", debug],
  ["/api/followups/:id/:action", followups],
  ["/api/filters/:action", filters],
  ["/api/gmail/:action", gmail],
  ["/api/labels/:action", labels],
  ["/api/loops/:id/:action", loops],
  ["/api/mcp", mcp],
  ["/api/media", media],
  ["/api/onboarding/backtest", backtest],
  ["/api/onboarding/profile", profile],
  ["/api/people/:id/:action", people],
  ["/api/receipts/:id/:action", receipts],
  ["/api/remote/:action", remote],
  ["/api/rules", rules],
  ["/api/sample", sample],
  ["/api/settings/:action", settings],
  ["/api/slack/:action", slack],
  ["/api/state", state],
  ["/api/webhooks/:source", webhooks],
];
