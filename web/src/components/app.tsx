import { useCallback, useEffect, useRef, useState } from "react";
import type { Payload } from "@/engine/types";
import type { Snapshot } from "@/engine/view";
import { getState, post, type ApiResult, type Me } from "@/lib/api";
import { Inbox } from "./inbox";
import { Jobs } from "./jobs";
import { Memory } from "./memory";
import { Onboarding } from "./onboarding";
import { Sidebar, type View } from "./sidebar";
import { AccountSetup } from "./account-setup";
import { PhoneAlert } from "./phone-alert";
import { SendBar } from "./send-bar";
import { Newsletters } from "./newsletters";
import { FULL } from "@/lib/flags";
import { INBOX, Nav, type V1View } from "./nav";
import { Icon } from "./ui";
import { UnifiedInbox } from "./unified";
import { labelsOnFor } from "./mail";

function useMobile() {
  const [m, setM] = useState(false);
  useEffect(() => {
    const q = window.matchMedia("(max-width: 767px)");
    const on = () => setM(q.matches);
    on();
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return m;
}

export function App({ me }: { me: Me }) {
  const [state, setState] = useState<Snapshot | null>(null);
  const [view, setView] = useState<View>({ kind: "box", box: "needs" });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [searchSignal, setSearchSignal] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: "learned" | "error" } | null>(null);
  const [edits, setEdits] = useState<Record<string, Payload>>({});
  const mobile = useMobile();
  const busy = useRef(false);
  const [onboarding, setOnboarding] = useState(false);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    try {
      setState(await getState());
    } catch {
      /* signed out or not ready: root.tsx takes over */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => document.visibilityState === "visible" && void refresh(), 3000);
    return () => clearInterval(t);
  }, [refresh]);

  const loaded = !!state;
  useEffect(() => {
    if (!loaded) return;
    const q = new URLSearchParams(window.location.search);
    const err = q.get("gmail_error") ?? q.get("slack_error");
    if (q.get("gmail") === "connected") setToast({ text: "Mail connected. Reading the last 14 days.", tone: "learned" });
    else if (q.get("slack") === "connected") setToast({ text: "Slack connected. Reading your messages from the last 14 days.", tone: "learned" });
    else if (err) setToast({ text: err, tone: "error" });
    if (q.has("gmail") || q.has("slack") || err) window.history.replaceState(null, "", "/");
  }, [loaded]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);

  const act = useCallback(async (url: string, body?: unknown, applyDelayMs = 0): Promise<ApiResult> => {
    busy.current = true;
    try {
      const res = await post(url, body);
      if (res.error) setToast({ text: res.error, tone: "error" });
      if (res.learned) setToast({ text: res.learned.startsWith("Learned") ? res.learned : `Learned: ${res.learned}`, tone: "learned" });
      if (applyDelayMs) await new Promise((r) => setTimeout(r, applyDelayMs));
      setState(res.state);
      return res;
    } finally {
      busy.current = false;
    }
  }, []);

  const setEdit = useCallback((artifactId: string, p: Payload | undefined) => {
    setEdits((e) => {
      const n = { ...e };
      if (p) n[artifactId] = p;
      else delete n[artifactId];
      return n;
    });
  }, []);

  if (!state) return <div className="min-h-dvh" />;
  // The desktop app's first launch: the account, or the email for our news, before anything else.
  if (state.accountStep && !me.phone) return <AccountSetup step={state.accountStep} onChanged={() => void refresh()} />;
  if (state && !state.onboarded && !onboarding) setOnboarding(true);
  if (!state.onboarded || onboarding)
    return (
      <Onboarding
        state={state}
        onDone={async () => {
          setState(await getState());
          setOnboarding(false);
        }}
      />
    );

  if (!FULL)
    return (
      <Shell mobile={mobile} drawer={drawer} setDrawer={setDrawer} collapsed={collapsed} setCollapsed={setCollapsed} toast={toast} sendBar={<><SendBar sends={state.gmailSends ?? []} onChanged={() => void refresh()} />{!me.phone && <PhoneAlert alerts={state.phoneAlerts ?? []} onChanged={() => void refresh()} />}</>}>
        {(v1, setV1, searchSignal, onSearch) => {
          const sidebar = <Nav state={state} view={v1} setView={(v) => { setV1(v); setDrawer(false); }} onSearch={onSearch} onCollapse={mobile ? undefined : () => setCollapsed(true)} act={act} />;
          const content =
            v1.kind === "list" ? (
              <UnifiedInbox key={v1.key} state={state} act={act} view={v1} mobile={mobile} searchSignal={searchSignal} onMenu={() => setDrawer(true)} onSaved={setV1} />
            ) : v1.kind === "newsletters" ? (
              <Newsletters mobile={mobile} onMenu={mobile ? () => setDrawer(true) : undefined} showAccount={(state.gmail.accounts?.length ?? 0) > 1} labelsOn={(a) => labelsOnFor(state, a)} />
            ) : (
              <Memory state={state} act={act} me={me} tabs={["How you write", "Connected", "Models", "Account"]} title="Settings" onMenu={mobile ? () => setDrawer(true) : undefined} />
            );
          return { sidebar, content };
        }}
      </Shell>
    );

  const pick = (v: View) => {
    setView(v);
    setDrawer(false);
    if (v.kind === "box") setSelectedId(null);
  };
  const openChat = (personId: string) => {
    setView({ kind: "box", box: "all" });
    setSelectedId(personId);
  };
  const sidebar = (
    <Sidebar
      state={state}
      view={view}
      setView={pick}
      onSearch={() => {
        if (view.kind !== "box") setView({ kind: "box", box: "all" });
        setDrawer(false);
        setSearchSignal((n) => n + 1);
      }}
      onCollapse={mobile ? undefined : () => setCollapsed(true)}
      onSample={(on) => void act("/api/sample", { on })}
    />
  );
  const content =
    view.kind === "box" ? (
      <Inbox
        state={state}
        act={act}
        box={view.box}
        selectedId={selectedId}
        setSelectedId={setSelectedId}
        edits={edits}
        setEdit={setEdit}
        clearEdits={(ids) => ids.forEach((i) => setEdit(i, undefined))}
        mobile={mobile}
        searchSignal={searchSignal}
        onMenu={() => setDrawer(true)}
      />
    ) : view.kind === "newsletters" ? (
      <Newsletters mobile={mobile} onMenu={mobile ? () => setDrawer(true) : undefined} showAccount={(state.gmail.accounts?.length ?? 0) > 1} labelsOn={(a) => !!state.gmail.accounts?.find((x) => x.email === a)?.labels?.on} />
    ) : view.kind === "jobs" ? (
      <Jobs state={state} act={act} job={view.job} open={(job) => setView({ kind: "jobs", job })} openChat={openChat} onMenu={mobile ? () => setDrawer(true) : undefined} />
    ) : (
      <Memory state={state} act={act} me={me} onMenu={mobile ? () => setDrawer(true) : undefined} />
    );

  return (
    <div className="h-dvh overflow-hidden">
      {mobile ? (
        <>
          {content}
          {drawer && (
            <div className="fixed inset-0 z-40 flex bg-black/30" onClick={() => setDrawer(false)}>
              <div className="h-full w-[280px] bg-ground shadow-2xl" style={{ paddingTop: "env(safe-area-inset-top)" }} onClick={(e) => e.stopPropagation()}>{sidebar}</div>
            </div>
          )}
        </>
      ) : (
        <div className="flex h-full">
          {collapsed ? (
            <div className="flex w-12 shrink-0 flex-col items-center pt-3">
              <button onClick={() => setCollapsed(false)} className="rounded-lg p-1.5 text-faint hover:bg-sunk hover:text-ink" title="Show sidebar">
                <Icon name="sidebar" size={17} />
              </button>
            </div>
          ) : (
            <aside className="w-[236px] shrink-0">{sidebar}</aside>
          )}
          <div className="min-w-0 flex-1 py-2 pr-2">
            <div className="h-full overflow-hidden rounded-2xl border border-line bg-surface shadow-[0_1px_3px_rgba(0,0,0,0.04)]">{content}</div>
          </div>
        </div>
      )}

      {state && <SendBar sends={state.gmailSends ?? []} onChanged={() => void refresh()} />}
      {state && !me.phone && <PhoneAlert alerts={state.phoneAlerts ?? []} onChanged={() => void refresh()} />}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-40 flex justify-center px-4 md:bottom-8">
          <div className={`rise rounded-full px-4 py-2 text-[14px] shadow-lg ${toast.tone === "learned" ? "bg-ink text-ground" : "bg-warn text-ground"}`}>{toast.text}</div>
        </div>
      )}
    </div>
  );
}

/** The v1 frame: sidebar, content, the phone drawer and the toast (the full product keeps its own above). */
function Shell({
  mobile,
  drawer,
  setDrawer,
  collapsed,
  setCollapsed,
  toast,
  sendBar,
  children,
}: {
  mobile: boolean;
  drawer: boolean;
  setDrawer: (on: boolean) => void;
  collapsed: boolean;
  setCollapsed: (on: boolean) => void;
  toast: { text: string; tone: "learned" | "error" } | null;
  /** Gmail Send with Undo: the countdown and Undo for each held send. */
  sendBar: React.ReactNode;
  children: (view: V1View, setView: (v: V1View) => void, searchSignal: number, onSearch: () => void) => { sidebar: React.ReactNode; content: React.ReactNode };
}) {
  const [view, setView] = useState<V1View>(INBOX);
  const [searchSignal, setSearchSignal] = useState(0);
  const onSearch = () => {
    if (view.kind !== "list") setView(INBOX);
    setDrawer(false);
    setSearchSignal((n) => n + 1);
  };
  const { sidebar, content } = children(view, setView, searchSignal, onSearch);
  return (
    <div className="h-dvh overflow-hidden">
      {mobile ? (
        <>
          {content}
          {drawer && (
            <div className="fixed inset-0 z-40 flex bg-black/30" onClick={() => setDrawer(false)}>
              <div className="h-full w-[280px] bg-ground shadow-2xl" style={{ paddingTop: "env(safe-area-inset-top)" }} onClick={(e) => e.stopPropagation()}>{sidebar}</div>
            </div>
          )}
        </>
      ) : (
        <div className="flex h-full">
          {collapsed ? (
            <div className="flex w-12 shrink-0 flex-col items-center pt-3">
              <button onClick={() => setCollapsed(false)} className="rounded-lg p-1.5 text-faint hover:bg-sunk hover:text-ink" title="Show sidebar">
                <Icon name="sidebar" size={17} />
              </button>
            </div>
          ) : (
            <aside className="w-[236px] shrink-0">{sidebar}</aside>
          )}
          <div className="min-w-0 flex-1 py-2 pr-2">
            <div className="h-full overflow-hidden rounded-2xl border border-line bg-surface">{content}</div>
          </div>
        </div>
      )}
      {sendBar}
      {toast && (
        <div className="pointer-events-none fixed inset-x-0 bottom-24 z-40 flex justify-center px-4 md:bottom-8">
          <div className={`rise rounded-full px-4 py-2 text-[14px] shadow-lg ${toast.tone === "learned" ? "bg-ink text-ground" : "bg-warn text-ground"}`}>{toast.text}</div>
        </div>
      )}
    </div>
  );
}
