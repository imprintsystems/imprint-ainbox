// What Enter does in the reply box. Short messages (chats: WhatsApp, LinkedIn, Slack): Enter sends,
// Shift+Enter starts a new line. Long messages (email): Enter starts a new line, Cmd/Ctrl+Enter sends.
// Cmd/Ctrl+Enter sends in both. The owner can switch per app; the choice is kept in this browser.
// On touch screens Enter always starts a new line (the send button sends), as in phone chat apps.
import { useEffect, useState } from "react";

export type EnterMode = "short" | "long";

const key = (channel: string) => `imprint:enter:${channel}`;
export const defaultEnterMode = (channel: string): EnterMode => (channel === "gmail" ? "long" : "short");

function saved(channel: string): EnterMode {
  const v = typeof localStorage === "undefined" ? null : localStorage.getItem(key(channel));
  return v === "short" || v === "long" ? v : defaultEnterMode(channel);
}

export const touchOnly = () => typeof matchMedia !== "undefined" && matchMedia("(hover: none) and (pointer: coarse)").matches;
export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function useEnterMode(channel: string): [EnterMode, (m: EnterMode) => void] {
  const [mode, setMode] = useState<EnterMode>(() => saved(channel));
  useEffect(() => setMode(saved(channel)), [channel]);
  const set = (m: EnterMode) => {
    if (m === defaultEnterMode(channel)) localStorage.removeItem(key(channel));
    else localStorage.setItem(key(channel), m);
    setMode(m);
  };
  return [mode, set];
}

/** This key press sends the message. */
export function sendsOnEnter(e: React.KeyboardEvent, mode: EnterMode): boolean {
  if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return false;
  if (e.metaKey || e.ctrlKey) return true;
  if (e.shiftKey || e.altKey) return false;
  return mode === "short" && !touchOnly();
}

/** The hint under the box, which also switches the mode. */
export function enterHint(mode: EnterMode): { now: string; other: string } {
  const mod = isMac() ? "⌘" : "Ctrl+";
  return mode === "short" ? { now: "Enter sends · Shift+Enter new line", other: "Switch to long messages" } : { now: `Enter new line · ${mod}Enter sends`, other: "Switch to short messages" };
}
