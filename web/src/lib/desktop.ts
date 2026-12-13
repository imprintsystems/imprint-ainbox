// The desktop app's own settings (desktop/src-tauri/src/main.rs), when the inbox is shown in its window.
// The app lets only the inbox's pages call these, and only these. Anywhere else (a browser, a phone)
// there is no app: desktopSettings() resolves to null and nothing shows.

export interface DesktopSettings {
  mode: "local" | "server" | null;
  serverUrl: string | null;
  /** The inbox on this computer sends nothing while on. */
  testMode: boolean;
  startAtLogin: boolean;
  version: string;
  /** The update item's text ("Check for updates", "Checking for updates…", "Up to date (0.1.0) · check again"...). */
  update: string | null;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function invoke(): Invoke | undefined {
  const w = window as unknown as { __TAURI__?: { core?: { invoke?: Invoke } }; __TAURI_INTERNALS__?: { invoke?: Invoke } };
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke;
}

export async function desktopSettings(): Promise<DesktopSettings | null> {
  const call = invoke();
  if (!call) return null;
  return call<DesktopSettings>("app_settings").catch(() => null);
}

const run = (cmd: string, args?: Record<string, unknown>) => invoke()?.(cmd, args) ?? Promise.resolve();

export const desktop = {
  changeSetup: () => run("app_change_setup"),
  setTestMode: (on: boolean) => run("app_set_test_mode", { on }),
  setStartAtLogin: (on: boolean) => run("app_set_start_at_login", { on }),
  checkUpdates: () => run("app_check_updates"),
};
