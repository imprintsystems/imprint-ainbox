// Claude Code and Codex on the machine running this inbox: the owner's own subscription does the reading
// (sorting and drafts), with no key to paste. Both are often installed somewhere other than the PATH,
// inside an app (VS Code's extension, the Claude or ChatGPT app), so we look in the usual places,
// newest first. Signed in or not is asked of the program itself; its login never comes here.
import { execFile } from "node:child_process";
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

export type Assistant = "claude" | "codex";

export interface AssistantStatus {
  found: boolean;
  /** Signed in with the owner's account; null when the program couldn't say. */
  signedIn: boolean | null;
  path?: string;
  version?: string;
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

function candidates(which: Assistant): string[] {
  const home = homedir();
  const onPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, which));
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

/** The program to run: the one the owner named, else the first found. */
export function findAssistant(which: Assistant, named?: string): string | null {
  if (named) {
    const p = named.replace(/^~(?=\/)/, homedir());
    return runnable(p) ? p : null;
  }
  return candidates(which).find(runnable) ?? null;
}

const run = (bin: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(bin, args, { timeout: 15_000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}\n${stderr}` }));
  });

export async function assistantStatus(which: Assistant, named?: string): Promise<AssistantStatus> {
  const path = findAssistant(which, named);
  if (!path) return { found: false, signedIn: null };
  const [v, auth] = await Promise.all([run(path, ["--version"]), run(path, which === "claude" ? ["auth", "status"] : ["login", "status"])]);
  const version = v.out.match(/\d+\.\d+\.\d+[\w.-]*/)?.[0];
  let signedIn: boolean | null = null;
  if (which === "claude") {
    try {
      signedIn = !!(JSON.parse(auth.out.slice(auth.out.indexOf("{"), auth.out.lastIndexOf("}") + 1)) as { loggedIn?: boolean }).loggedIn;
    } catch {
      signedIn = null;
    }
  } else {
    signedIn = /logged in/i.test(auth.out) ? auth.ok && !/not logged in/i.test(auth.out) : auth.ok ? null : false;
  }
  return { found: true, signedIn, path, ...(version ? { version } : {}) };
}
