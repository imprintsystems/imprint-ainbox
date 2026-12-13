// Runs one program and starts it again when it stops, waiting longer after each quick crash.
// Every line it prints goes to our own output with its name in front.
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

export interface ProgramSpec {
  name: string;
  cmd: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export type Log = (line: string) => void;

const FIRST_WAIT_MS = 1000;
const LONGEST_WAIT_MS = 30_000;
/** Up this long: the next crash starts again from the shortest wait. */
const HEALTHY_AFTER_MS = 60_000;
const STOP_GRACE_MS = 10_000;

export class Program {
  private child: ChildProcess | null = null;
  private stopping = false;
  private wait = FIRST_WAIT_MS;
  private timer: ReturnType<typeof setTimeout> | null = null;
  restarts = 0;

  readonly spec: ProgramSpec;
  private readonly log: Log;

  constructor(spec: ProgramSpec, log: Log) {
    this.spec = spec;
    this.log = log;
  }

  get running(): boolean {
    return !!this.child && this.child.exitCode === null && this.child.signalCode === null;
  }

  start() {
    this.stopping = false;
    this.launch();
  }

  private launch() {
    const { name, cmd, args, cwd, env } = this.spec;
    const startedAt = Date.now();
    const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", (line) => this.log(`[${name}] ${line}`));
    child.on("error", (e) => this.log(`[${name}] could not start: ${e.message}`));
    child.on("close", (code, signal) => {
      if (this.child === child) this.child = null;
      if (this.stopping) return;
      if (Date.now() - startedAt > HEALTHY_AFTER_MS) this.wait = FIRST_WAIT_MS;
      this.log(`[boot] ${name} stopped (${signal ?? `exit ${code}`}), starting it again in ${Math.round(this.wait / 1000)} s`);
      this.restarts++;
      this.timer = setTimeout(() => this.launch(), this.wait);
      this.wait = Math.min(this.wait * 2, LONGEST_WAIT_MS);
    });
  }

  /** SIGTERM, then SIGKILL after a grace period. Resolves once the program is gone. */
  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>((resolve) => {
      const kill = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
      child.once("close", () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill("SIGTERM");
    });
  }
}

/** Run a program once to completion (bridge config generation); rejects with its output on failure. */
export function runOnce(cmd: string, args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${args.join(" ")} exited ${code}: ${out.trim().slice(-2000)}`))));
  });
}
