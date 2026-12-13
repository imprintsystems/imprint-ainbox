// Claude Code and Codex as the owner's own subscription: found, signed in or not, and sorting through them.
// Stand-in programs answer like the real ones (claude auth status, codex login status, a prompt's answer).
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/persist", () => ({ kvGet: () => null, kvSet: () => undefined }));

const { assistantStatus, findAssistant, forgetAssistants } = await import("./assistants");
const { cleanEnv, resetUserEnv, userEnv } = await import("./user-env");
const { askFor, cliAsk, typesafeMode } = await import("@/engine/judgments");
const { cleanChoice, providers, resetProviders, saveChoice } = await import("@/settings/providers");

const dir = mkdtempSync(join(tmpdir(), "ainbox-assistants-"));
function program(name: string, script: string) {
  const p = join(dir, name);
  writeFileSync(p, `#!/bin/sh\n${script}\n`);
  chmodSync(p, 0o755);
  return p;
}

const claude = (signedIn: boolean) =>
  program(
    `claude-${signedIn}`,
    `case "$1" in
  --version) echo "2.1.346 (Claude Code)";;
  auth) echo '{"loggedIn": ${signedIn}, "authMethod": "claude.ai"}';;
  -p) cat > /dev/null; echo '{"is_error": false, "result": "{\\"asks\\": 0.92, \\"urgency\\": 2}"}';;
esac`,
  );
const codex = (signedIn: boolean) =>
  program(
    `codex-${signedIn}`,
    `case "$1" in
  --version) echo "codex-cli 0.165.0";;
  login) ${signedIn ? 'echo "Logged in using ChatGPT"' : 'echo "Not logged in"; exit 1'};;
  exec) cat > /dev/null; while [ "$1" != "--output-last-message" ]; do shift; done; echo '{"asks": 0.1, "urgency": 0}' > "$2";;
esac`,
  );

const body = {
  model: "jev-latest",
  state: { owner: { name: "Owner" }, messages: [{ from: "Ana", text: "Can you send me the contract today?" }] },
  questions: { asks: { type: "noul" as const, instructions: "Does Ana ask for something?" }, urgency: { type: "score" as const, instructions: "By when?", criteria: ["A week", "This week", "Today"] } },
};

const savedEnv = { PATH: process.env.PATH, SHELL: process.env.SHELL };
afterEach(() => {
  process.env.PATH = savedEnv.PATH;
  if (savedEnv.SHELL === undefined) delete process.env.SHELL;
  else process.env.SHELL = savedEnv.SHELL;
  resetUserEnv();
  forgetAssistants();
  resetProviders();
  delete process.env.AINBOX_TYPESAFE;
});

describe("finding them", () => {
  it("the program the owner named, ~ for their home; nothing when it isn't there", async () => {
    const p = claude(true);
    expect(await findAssistant("claude", p)).toMatchObject({ path: p, command: p, args: [] });
    expect(await findAssistant("claude", join(dir, "nope"))).toBeNull();
    expect(await findAssistant("codex", "~/surely-not-a-codex")).toBeNull();
  });

  it("a copy that doesn't start is found but not used, and says why", async () => {
    const broken = program("claude-broken", `echo "env: 'node': No such file or directory" >&2; exit 127`);
    expect(await findAssistant("claude", broken)).toBeNull();
    expect(await assistantStatus("claude", broken)).toEqual({ found: true, signedIn: null, path: broken, problem: "env: 'node': No such file or directory" });
  });

  it("a Node.js script with no node on the PATH runs with the inbox's own Node", async () => {
    const script = join(dir, "claude-node.js");
    writeFileSync(script, `#!/usr/bin/env node\nif (process.argv[2] === "--version") console.log("2.0.1 (Claude Code)");\nelse console.log('{"loggedIn": true}');\n`);
    chmodSync(script, 0o755);
    delete process.env.SHELL;
    process.env.PATH = "/nowhere";
    resetUserEnv();
    expect(await findAssistant("claude", script)).toMatchObject({ path: script, command: process.execPath, args: [script] });
    expect(await assistantStatus("claude", script)).toMatchObject({ found: true, signedIn: true, version: "2.0.1" });
  });

  it("signed in or not, as the program says", async () => {
    expect(await assistantStatus("claude", claude(true))).toMatchObject({ found: true, signedIn: true, version: "2.1.346" });
    expect(await assistantStatus("claude", claude(false))).toMatchObject({ found: true, signedIn: false });
    expect(await assistantStatus("codex", codex(true))).toMatchObject({ found: true, signedIn: true, version: "0.165.0" });
    expect(await assistantStatus("codex", codex(false))).toMatchObject({ found: true, signedIn: false });
    expect(await assistantStatus("codex", join(dir, "nope"))).toEqual({ found: false, signedIn: null });
  });
});

describe("sorting with them", () => {
  it("Claude Code answers the typed questions", async () => {
    saveChoice("sorting", { kind: "claude-cli", bin: claude(true) });
    expect(typesafeMode()).toBe("subscription");
    expect(askFor()).toBe(cliAsk);
    expect(await cliAsk(body)).toEqual({ asks: { type: "noul", noul: 0.92 }, urgency: { type: "score", score: 2, probabilities: {} } });
  });

  it("Codex answers them too", async () => {
    saveChoice("sorting", { kind: "codex-cli", bin: codex(true) });
    expect(typesafeMode()).toBe("codex");
    expect(await cliAsk(body)).toEqual({ asks: { type: "noul", noul: 0.1 }, urgency: { type: "score", score: 0, probabilities: {} } });
  });

  it("not installed: an error the inbox logs, and its own rules sort instead", async () => {
    saveChoice("sorting", { kind: "claude-cli", bin: join(dir, "nope") });
    await expect(cliAsk(body)).rejects.toThrow(/Claude Code did not answer/);
  });

  it("the error says why, in the program's words", async () => {
    const out = program("claude-signed-out", `case "$1" in
  --version) echo "2.1.346 (Claude Code)";;
  -p) cat > /dev/null; echo '{"is_error": true, "result": "Not logged in · Please run /login"}'; exit 1;;
esac`);
    saveChoice("sorting", { kind: "claude-cli", bin: out });
    await expect(cliAsk(body)).rejects.toThrow("Claude Code did not answer: Not logged in · Please run /login");
  });

  it("chosen in the app, or with AINBOX_TYPESAFE=subscription|codex on a server", () => {
    expect(cleanChoice("sorting", { kind: "codex-cli" }, providers().sorting)).toEqual({ choice: { kind: "codex-cli" } });
    process.env.AINBOX_TYPESAFE = "subscription";
    expect(providers().sorting.kind).toBe("claude-cli");
    process.env.AINBOX_TYPESAFE = "codex";
    expect(providers().sorting.kind).toBe("codex-cli");
  });
});

describe("their environment", () => {
  it("nothing from inside the AppImage, none of the inbox's own settings", () => {
    const env = cleanEnv({
      APPDIR: "/tmp/.mount_AInboxX",
      APPIMAGE: "/home/a/AInbox.AppImage",
      PATH: "/tmp/.mount_AInboxX/usr/bin/:/usr/local/bin:/usr/bin",
      LD_LIBRARY_PATH: "/tmp/.mount_AInboxX/usr/lib/:/tmp/.mount_AInboxX/lib/",
      PYTHONHOME: "/tmp/.mount_AInboxX/usr/",
      XDG_DATA_DIRS: "/tmp/.mount_AInboxX/usr/share/:/usr/share",
      AINBOX_APP_TOKEN: "secret",
      MATRIX_URL: "http://127.0.0.1:1",
      HOME: "/home/a",
      HTTPS_PROXY: "http://proxy:3128",
    });
    expect(env).toEqual({ PATH: "/usr/local/bin:/usr/bin", XDG_DATA_DIRS: "/usr/share", HOME: "/home/a", HTTPS_PROXY: "http://proxy:3128" });
  });

  it("the PATH the owner's shell gives (nvm and the like), first", async () => {
    const shellDir = join(dir, "shell");
    mkdirSync(shellDir, { recursive: true });
    const sh = join(shellDir, "sh");
    writeFileSync(sh, `#!/bin/sh\nPATH="/from/the/shell/bin:$PATH"; export PATH\neval "$2"\n`);
    chmodSync(sh, 0o755);
    process.env.SHELL = sh;
    process.env.PATH = "/usr/bin:/bin";
    resetUserEnv();
    expect((await userEnv()).PATH).toBe("/from/the/shell/bin:/usr/bin:/bin");
  });

  it("a shell that says nothing leaves the PATH as it was", async () => {
    process.env.SHELL = program("sh", "exit 1");
    process.env.PATH = "/usr/bin:/bin";
    resetUserEnv();
    expect((await userEnv()).PATH).toBe("/usr/bin:/bin");
  });
});
