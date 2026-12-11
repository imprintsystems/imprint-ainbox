import type { Snapshot } from "@/engine/view";

export type ApiResult = { state: Snapshot; error?: string; learned?: string | null; payload?: unknown; outcomes?: string[] };

/** 401 when the session ended, 403 + mustChange while the login is still admin/admin: the shell (root.tsx) takes over. */
export const SIGNED_OUT = "imprint:signed-out";

async function check(res: Response) {
  if (res.status === 401) {
    window.dispatchEvent(new Event(SIGNED_OUT));
    throw new Error("Signed out");
  }
  // Other 403s are the engine's guards answering; this one means "change admin/admin first".
  if (res.status === 403 && ((await res.clone().json().catch(() => null)) as { mustChange?: boolean } | null)?.mustChange) {
    window.dispatchEvent(new Event(SIGNED_OUT));
    throw new Error("Change the login and password first");
  }
  return res;
}

export async function post(url: string, body: unknown = {}): Promise<ApiResult> {
  const res = await check(await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));
  return res.json();
}

export async function getState(): Promise<Snapshot> {
  const res = await check(await fetch("/api/state", { cache: "no-store" }));
  return res.json();
}

/** The inbox's owner. mustChange: still admin/admin, so only the change screen is shown. */
export interface Me {
  login: string;
  mustChange: boolean;
  /** The desktop app's own inbox on this computer: no login, nothing to change. */
  local?: boolean;
  /** Opened from the phone, through the relay (the website sets it): no settings of the computer here. */
  phone?: boolean;
}

export async function getMe(): Promise<Me | null> {
  const res = await fetch("/me", { cache: "no-store" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`Imprint is not reachable (${res.status})`);
  return res.json();
}

/** POST JSON to the sign-in routes; the error message from the server when it refuses. */
export async function send<T>(url: string, body: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.ok) return { ok: true, data };
  return { ok: false, error: data.error ?? `Something went wrong (${res.status})` };
}

export function ago(t: number, now: number): string {
  const d = now - t;
  const m = Math.round(d / 60000);
  if (Math.abs(m) < 1) return "now";
  if (m < 0) {
    const f = -m;
    if (f < 60) return `in ${f}m`;
    if (f < 48 * 60) return `in ${Math.round(f / 60)}h`;
    return `in ${Math.round(f / 1440)}d`;
  }
  if (m < 60) return `${m}m ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)}h ago`;
  return `${Math.round(m / 1440)}d ago`;
}
