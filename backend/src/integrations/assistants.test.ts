// Claude Code and Codex as the owner's own subscription: found, signed in or not, and sorting through them.
// Stand-in programs answer like the real ones (claude auth status, codex login status, a prompt's answer).
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/db/persist", () => ({ kvGet: () => null, kvSet: () => undefined }));

const { assistantStatus, findAssistant } = await import("./assistants");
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

afterEach(() => {
  resetProviders();
  delete process.env.AINBOX_TYPESAFE;
});

describe("finding them", () => {
  it("the program the owner named, ~ for their home; nothing when it isn't there", () => {
    const p = claude(true);
    expect(findAssistant("claude", p)).toBe(p);
    expect(findAssistant("claude", join(dir, "nope"))).toBeNull();
    expect(findAssistant("codex", "~/surely-not-a-codex")).toBeNull();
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

  it("chosen in the app, or with AINBOX_TYPESAFE=subscription|codex on a server", () => {
    expect(cleanChoice("sorting", { kind: "codex-cli" }, providers().sorting)).toEqual({ choice: { kind: "codex-cli" } });
    process.env.AINBOX_TYPESAFE = "subscription";
    expect(providers().sorting.kind).toBe("claude-cli");
    process.env.AINBOX_TYPESAFE = "codex";
    expect(providers().sorting.kind).toBe("codex-cli");
  });
});
