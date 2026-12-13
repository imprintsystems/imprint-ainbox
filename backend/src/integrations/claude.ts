import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { draftsChoice, type DraftsChoice } from "@/settings/providers";
import { findAssistant, forgetAssistants, why } from "./assistants";
import { llmChat } from "./llm";

/**
 * Who writes drafts, promises and learned rules: the owner's choice in the app, else the environment
 * (settings/providers.ts). The short names are what the app shows.
 */
export function drafter(c: DraftsChoice = draftsChoice()): "subscription" | "codex" | "api" | "local" | "mock" | "off" {
  return ({ off: "off", anthropic: "api", "claude-cli": "subscription", "codex-cli": "codex", openai: "local", mock: "mock" } as const)[c.kind];
}

export async function complete(system: string, user: string, maxTokens: number, c: DraftsChoice = draftsChoice()): Promise<string | null> {
  switch (c.kind) {
    case "off":
      return null;
    case "claude-cli":
      return viaClaudeCli(system, user, c);
    case "codex-cli":
      return viaCodexCli(system, user, c);
    case "mock":
      return mockComplete(system, user);
    case "openai":
      return llmChat([{ role: "system", content: system }, { role: "user", content: user }], { maxTokens }, c);
    case "anthropic": {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": c.apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: c.model || "claude-sonnet-4-5", max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] }),
        signal: AbortSignal.timeout(60_000),
      }).catch(() => null);
      if (!res?.ok) return null;
      const body = (await res.json()) as { content?: { type: string; text?: string }[] };
      return body.content?.find((x) => x.type === "text")?.text?.trim() ?? null;
    }
  }
}

/**
 * AINBOX_CLAUDE=mock, for local development and the browser tests only (no model, no network):
 * a fixed short draft that names the last message it answers, or the owner's rough note written out
 * (first letter up, a full stop). Summaries and loose ends get no answer,
 * so the plain patterns answer them, as without a model.
 */
function mockComplete(system: string, user: string): string | null {
  if (!system.includes('{"message"')) return null;
  const note = user.match(/Rough note: """([\s\S]*?)"""/)?.[1]?.trim();
  if (note) return JSON.stringify({ message: `${note[0].toUpperCase()}${note.slice(1)}${/[.!?]$/.test(note) ? "" : "."}` });
  const said = user.match(/Conversation so far:\n([\s\S]*?)(?:\n\n|$)/)?.[1]?.trim().split("\n").pop() ?? "";
  const topic = said.replace(/^[^:]*\([a-z]+\):\s*/, "").split(/[.!?\n]/)[0].trim().slice(0, 60);
  return JSON.stringify({ message: topic ? `Thanks for this. On “${topic}”: [gap]` : "Thanks for this. [gap]" });
}

/** Why the last call to Claude Code or Codex gave no answer, in the program's words (null: it answered). */
let lastProblem: string | null = null;
export const assistantProblem = () => lastProblem;
function failed(problem: string): null {
  lastProblem = problem;
  forgetAssistants();
  return null;
}

/** Claude Code with the owner's own login on this machine (their subscription). Nothing is kept: no tools, no session. */
async function viaClaudeCli(system: string, user: string, c: { model?: string; bin?: string }): Promise<string | null> {
  const l = await findAssistant("claude", c.bin);
  if (!l) return failed(c.bin ? `${c.bin} doesn't start` : "no Claude Code that starts was found");
  const args = [...l.args, "-p", "--model", c.model || "sonnet", "--system-prompt", system, "--tools", "", "--strict-mcp-config", "--setting-sources", "", "--no-session-persistence", "--output-format", "json"];
  const env = { ...l.env };
  delete env.ANTHROPIC_API_KEY;
  return new Promise((resolve) => {
    const child = execFile(l.command, args, { cwd: tmpdir(), env, timeout: 60_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      let out: { result?: string; is_error?: boolean } | null = null;
      try {
        out = JSON.parse(stdout) as { result?: string; is_error?: boolean };
      } catch {
        out = null;
      }
      if (out?.is_error) return resolve(failed(why(out.result ?? "") || "it answered with an error"));
      if (err || !out) return resolve(failed(why(String(stderr ?? "")) || why(String(stdout ?? "")) || (err?.killed ? "no answer within 60 seconds" : (err?.message ?? "no answer"))));
      lastProblem = null;
      resolve(out.result?.trim() ?? null);
    });
    // A program that exits before reading its input (wrong path, not logged in) must not crash the inbox.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(user);
  });
}

/**
 * Codex with the owner's own login on this machine. `codex exec` has no system prompt of its own, so
 * the instructions go first in the prompt; it runs read-only in an empty folder and its last message
 * is the answer.
 */
async function viaCodexCli(system: string, user: string, c: { model?: string; bin?: string }): Promise<string | null> {
  const l = await findAssistant("codex", c.bin);
  if (!l) return failed(c.bin ? `${c.bin} doesn't start` : "no Codex that starts was found");
  const dir = mkdtempSync(join(tmpdir(), "ainbox-codex-"));
  const out = join(dir, "answer.txt");
  const args = [...l.args, "exec", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never", "--output-last-message", out, ...(c.model ? ["--model", c.model] : []), "-"];
  const env = { ...l.env };
  delete env.OPENAI_API_KEY;
  return new Promise((resolve) => {
    const child = execFile(l.command, args, { cwd: dir, env, timeout: 120_000, maxBuffer: 4 << 20 }, (err, _stdout, stderr) => {
      let answer: string | null = null;
      try {
        if (!err) answer = readFileSync(out, "utf8").trim() || null;
      } catch {
        answer = null;
      }
      rmSync(dir, { recursive: true, force: true });
      if (!answer) return resolve(failed(why(String(stderr ?? "")) || (err?.killed ? "no answer within 2 minutes" : (err?.message ?? "no answer"))));
      lastProblem = null;
      resolve(answer);
    });
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(`${system}\n\n---\n\n${user}`);
  });
}
