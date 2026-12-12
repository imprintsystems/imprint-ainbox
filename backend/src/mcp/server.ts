// MCP for the owner's own agents (Claude Code, Codex...): read the inbox and prepare drafts.
// No tool sends anything: a draft lands in the person's chat in Imprint and waits for the owner's Send.
// Stateless Streamable HTTP; server.ts checks the owner's access key on /mcp before it gets here.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { saveStore } from "@/db/persist";
import { db } from "@/db/store";
import { handOff, settleHandoffs } from "@/engine/executor";
import { openFollowups } from "@/engine/followups";
import type { MessagePayload, Payload, Person, Store } from "@/engine/types";
import { cardFor, snapshot, type CardView } from "@/engine/view";
import { notWatched } from "@/engine/watch";

const text = (value: unknown) => ({ content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const iso = (t?: number) => (t ? new Date(t).toISOString() : undefined);

function draftOf(c: CardView) {
  const a = c.artifacts.find((x) => !x.executedAt && "body" in (x.payload as object));
  if (!a) return undefined;
  const p = a.payload as Payload as MessagePayload;
  return { kind: a.kind, to: p.to, subject: p.subject, body: p.body };
}

function summary(c: CardView) {
  const last = c.proof[c.proof.length - 1];
  return {
    personId: c.person.id,
    name: c.person.displayName,
    company: c.person.company,
    scope: c.person.scope,
    group: c.person.group || undefined,
    channels: c.channels,
    why: c.meta.reason,
    about: c.loop?.summary,
    lastMessage: last && { from: last.direction === "inbound" ? c.person.displayName : "you", at: iso(last.occurredAt), channel: last.channel, text: last.rawText.slice(0, 300) },
    draft: c.loop && draftOf(c),
  };
}

/** Not-watched conversations don't exist for the owner's tools (no AI on them, Claude Code included). */
function findPerson(store: Store, personId: string): Person {
  const p = store.people.find((x) => x.id === personId && !x.sample && !notWatched(x));
  if (!p) throw new Error(`No person ${personId}. Use search_chats or needs_you to find ids.`);
  return p;
}

export function buildMcp(store: Store = db()): McpServer {
  const mcp = new McpServer({ name: "imprint-inbox", version: "0.1.0" }, { instructions: "The owner's Imprint inbox (Gmail, WhatsApp, LinkedIn, Slack). You can read it and prepare drafts; drafts wait in Imprint until the owner presses Send. Nothing can be sent from here." });
  const readOnly = { readOnlyHint: true, openWorldHint: false };

  mcp.registerTool("needs_you", { title: "What needs the owner", description: "Open conversations that need the owner now, most urgent first, with the reason and the prepared draft if there is one.", annotations: readOnly }, async () => {
    const s = snapshot(store);
    return text([...s.ready, ...s.more].filter((c) => !c.person.sample && !c.meta.notWatched && (c.meta.important || !!c.loop?.handoff)).map(summary));
  });

  mcp.registerTool(
    "search_chats",
    { title: "Search conversations", description: "Find people and conversations by name, company, email, phone or words in their messages.", inputSchema: { query: z.string().min(1), limit: z.number().int().min(1).max(50).optional() }, annotations: readOnly },
    async ({ query, limit }) => {
      const q = query.toLowerCase();
      const hits = store.people
        .filter((p) => !p.sample && !notWatched(p))
        .filter((p) => [p.displayName, p.company ?? "", ...p.identifiers.emails, ...p.identifiers.phones, ...p.identifiers.linkedin].some((v) => v.toLowerCase().includes(q)) || store.signals.some((s) => s.personId === p.id && s.rawText.toLowerCase().includes(q)))
        .map((p) => cardFor(store, p.id))
        .filter((c): c is CardView => !!c)
        .sort((a, b) => (b.proof.at(-1)?.occurredAt ?? 0) - (a.proof.at(-1)?.occurredAt ?? 0))
        .slice(0, limit ?? 10);
      return text(hits.map(summary));
    },
  );

  mcp.registerTool(
    "read_conversation",
    { title: "Read a conversation", description: "The messages with one person across all their apps, oldest first.", inputSchema: { personId: z.string(), limit: z.number().int().min(1).max(200).optional() }, annotations: readOnly },
    async ({ personId, limit }) => {
      const person = findPerson(store, personId);
      const msgs = store.signals // newest messages; groups name each author
        .filter((s) => s.personId === person.id)
        .sort((a, b) => a.occurredAt - b.occurredAt)
        .slice(-(limit ?? 30))
        .map((s) => ({ from: s.direction === "inbound" ? (s.author ?? person.displayName) : s.direction === "outbound" ? "you" : "meeting", at: iso(s.occurredAt), channel: s.channel, subject: s.subject, text: s.rawText }));
      return text({ person: { id: person.id, name: person.displayName, company: person.company, scope: person.scope, knownFacts: person.memory?.facts ?? [] }, messages: msgs });
    },
  );

  mcp.registerTool("open_promises", { title: "Open promises", description: "Things the owner said they would do, and questions of theirs left unanswered, with due dates.", annotations: readOnly }, async () =>
    text(openFollowups(store).filter((f) => { const p = store.people.find((x) => x.id === f.personId); return !!p && !notWatched(p); }).map((f) => ({ personId: f.personId, person: store.people.find((p) => p.id === f.personId)?.displayName, kind: f.kind, title: f.title, quote: f.quote, due: iso(f.dueAt) }))),
  );

  mcp.registerTool(
    "draft_reply",
    {
      title: "Prepare a draft",
      description: "Prepare a reply to one person, following an instruction (for example 'say Tuesday 10:00 works, ask for the agenda'). The draft is written in the owner's voice and shows up in their Imprint chat; the owner reviews and sends it. Returns the draft.",
      inputSchema: { personId: z.string(), instruction: z.string().min(3).max(1000) },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ personId, instruction }) => {
      const person = findPerson(store, personId);
      await handOff(store, person, instruction);
      await new Promise((r) => setTimeout(r, 1500));
      settleHandoffs(store);
      saveStore(store);
      const c = cardFor(store, person.id);
      const draft = c && draftOf(c);
      return text(draft ? { status: "Draft ready in Imprint; the owner sends it from there.", draft } : { status: "Imprint is still writing; it will appear in the owner's chat." });
    },
  );
  return mcp;
}

/** One request, one server + transport (stateless): nothing to clean up between agents. */
export async function handleMcp(req: Request): Promise<Response> {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  const mcp = buildMcp();
  await mcp.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    void mcp.close();
  }
}
