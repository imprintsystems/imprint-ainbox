// Claude Code and Codex on the machine running this inbox: the owner's own subscription does the reading
// (sorting and drafts), with no key to paste. Both are often installed somewhere other than the PATH,
// inside an app (VS Code's extension, the Claude or ChatGPT app), or added to PATH by the terminal's
// startup files (nvm...), so we look on the owner's shell PATH (user-env.ts) and in the usual places,
// newest first, and keep the first copy that actually runs. Signed in or not is asked of the program
// itself; its login never comes here.
import { execFile } from "node:child_process";
import { accessSync, closeSync, constants, openSync, readdirSync, readSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { userEnv } from "./user-env";

export type Assistant = "claude" | "codex";

export interface AssistantStatus {
  found: boolean;
  /** Signed in with the owner's account; null when the program couldn't say. */
  signedIn: boolean | null;
  path?: string;
  version?: string;
  /** Found, but it doesn't start (why, in the program's words). */
  problem?: string;
}

/** How to start one: the program, or the Node.js that runs it (a script and no `node` on the PATH). */
export interface Launch {
  path: string;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

const runnable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Every match of `dir/<prefix>*` + `rest`. */
function versioned(dir: string, prefix: string, rest: string): string[] {
  try {
    return readdirSync(dir)
      .filter((n) => n.startsWith(prefix))
      .map((n) => join(dir, n, rest))
      .filter(runnable);
  } catch {
    return [];
  }
}

/** The most recently installed first: apps and editors keep old versions next to new ones. */
const newest = (paths: string[]) => paths.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);

function candidates(which: Assistant, path: string): string[] {
  const home = homedir();
  const onPath = path.split(delimiter).filter(Boolean).map((d) => join(d, which));
  const usual = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(home, ".local/bin"), join(home, ".npm-global/bin"), join(home, ".bun/bin"), join(home, ".volta/bin")].map((d) => join(d, which));
  const editors = [".vscode", ".vscode-insiders", ".cursor", ".windsurf"].map((e) => join(home, e, "extensions"));
  if (which === "claude") {
    return [
      join(home, ".local/bin/claude"),
      join(home, ".claude/local/claude"),
      ...onPath,
      ...usual,
      ...newest([...versioned(join(home, "Library/Application Support/Claude/claude-code"), "", "claude.app/Contents/MacOS/claude"), ...editors.flatMap((d) => versioned(d, "anthropic.claude-code-", "resources/native-binary/claude"))]),
    ];
  }
  return [
    ...onPath,
    ...usual,
    "/Applications/Codex.app/Contents/Resources/codex",
    "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex",
    ...newest(editors.flatMap((d) => [...versioned(d, "openai.chatgpt-", "bin/macos-aarch64/codex"), ...versioned(d, "openai.chatgpt-", "bin/linux-x86_64/codex")])),
  ];
}

/** A Node.js script (`#!/usr/bin/env node`...): it needs a `node` to start. */
function nodeScript(p: string): boolean {
  try {
    const fd = openSync(p, "r");
    const head = Buffer.alloc(128);
    const n = readSync(fd, head, 0, 128, 0);
    closeSync(fd);
    return /^#!.*\bnode\b/.test(head.subarray(0, n).toString("utf8").split("\n")[0]);
  } catch {
    return false;
  }
}

/** Started directly, or by our own Node.js when it is a Node script and the owner's PATH has no `node`. */
function launch(path: string, env: NodeJS.ProcessEnv): Launch {
  const hasNode = (env.PATH ?? "").split(delimiter).some((d) => d && runnable(join(d, "node")));
  return nodeScript(path) && !hasNode ? { path, command: process.execPath, args: [path], env } : { path, command: path, args: [], env };
}

export const runLaunch = (l: Launch, args: string[], timeout = 15_000) =>
  new Promise<{ ok: boolean; out: string; err: string }>((resolve) => {
    const child = execFile(l.command, [...l.args, ...args], { env: l.env, cwd: tmpdir(), timeout, maxBuffer: 1 << 20 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout ?? ""), err: String(stderr ?? "") || (err ? err.message : "") }),
    );
    // Nothing to read: a program that waits for input must not wait for us.
    child.stdin?.on("error", () => undefined);
    child.stdin?.end();
  });

/** The last line a program wrote about its failure, short. */
export const why = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()
    ?.slice(0, 200) ?? "";

type Located = { launch: Launch; problem?: undefined } | { launch: null; problem?: { path: string; error: string } };
const found = new Map<string, { at: number; v: Located }>();
const KEEP_MS = 5 * 60_000;

/** The copy to run: the one the owner named, else the first that answers `--version`. */
async function locate(which: Assistant, named?: string): Promise<Located> {
  const key = `${which}:${named ?? ""}`;
  const hit = found.get(key);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.v;
  const env = await userEnv();
  const paths = named ? [named.replace(/^~(?=\/)/, homedir())] : [...new Set(candidates(which, env.PATH ?? ""))];
  let problem: { path: string; error: string } | undefined;
  let v: Located = { launch: null };
  for (const p of paths.filter(runnable)) {
    const l = launch(p, env);
    const r = await runLaunch(l, ["--version"]);
    if (r.ok) {
      v = { launch: l };
      break;
    }
    problem ??= { path: p, error: why(r.err || r.out) || "it doesn't start" };
  }
  if (!v.launch && problem) v = { launch: null, problem };
  found.set(key, { at: Date.now(), v });
  return v;
}

/** How to run it, or null when no copy starts. */
export async function findAssistant(which: Assistant, named?: string): Promise<Launch | null> {
  return (await locate(which, named)).launch;
}

/** Look again (after a failure: it may have been updated, moved or signed in since). */
export const forgetAssistants = () => found.clear();

export async function assistantStatus(which: Assistant, named?: string): Promise<AssistantStatus> {
  forgetAssistants();
  const at = await locate(which, named);
  if (!at.launch) return at.problem ? { found: true, signedIn: null, path: at.problem.path, problem: at.problem.error } : { found: false, signedIn: null };
  const l = at.launch;
  const [v, auth] = await Promise.all([runLaunch(l, ["--version"]), runLaunch(l, which === "claude" ? ["auth", "status"] : ["login", "status"])]);
  const version = v.out.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0];
  const authOut = `${auth.out}\n${auth.err}`;
  let signedIn: boolean | null = null;
  if (which === "claude") {
    try {
      signedIn = !!(JSON.parse(authOut.slice(authOut.indexOf("{"), authOut.lastIndexOf("}") + 1)) as { loggedIn?: boolean }).loggedIn;
    } catch {
      signedIn = null;
    }
  } else {
    signedIn = /logged in/i.test(authOut) ? auth.ok && !/not logged in/i.test(authOut) : auth.ok ? null : false;
  }
  return { found: true, signedIn, path: l.path, ...(version ? { version } : {}) };
}
