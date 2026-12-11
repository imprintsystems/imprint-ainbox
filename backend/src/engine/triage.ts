import type { RawSignal, TriggerType } from "./types";

export type Triage =
  | { actionable: true; trigger: TriggerType; coldPitch: boolean }
  | { actionable: false; reason: string };

const NEWSLETTER = /unsubscribe|newsletter|weekly digest|view in browser/i;
const RECEIPT = /receipt|payment received|your order|invoice paid/i;
const COLD = /we help (\w+ ){0,3}(founders|startups|companies|teams)|10x your|book a (quick|15-min) call|growth agency|lead gen/i;
const ASK = /\?|can you|could you|please|let me know|send (me|over|us)|what would|when (can|are)|are you free/i;
const PROMISE = /\b(I'?ll|I will|we'?ll)\s+(send|share|draft|intro|introduce|follow up|get back)/i;
const CLOSED = /^(thanks|thank you|great|perfect|sounds good|👍)[.!]*$/i;

export function triage(signal: RawSignal, knownContact: boolean): Triage {
  const text = `${signal.subject ?? ""}\n${signal.text}`;
  if (signal.direction === "outbound") return { actionable: false, reason: "Your own message (recorded for Shadow Mode)" };
  if (NEWSLETTER.test(text)) return { actionable: false, reason: "Newsletter" };
  if (RECEIPT.test(text)) return { actionable: false, reason: "Receipt" };
  if (CLOSED.test(signal.text.trim())) return { actionable: false, reason: "Thread closed" };
  if (!knownContact && COLD.test(text)) return { actionable: true, trigger: "inbound_push", coldPitch: true };
  if (signal.channel === "granola") {
    if (PROMISE.test(signal.text)) return { actionable: true, trigger: "granola_promise", coldPitch: false };
    if (signal.prep) return { actionable: true, trigger: signal.prep.trigger, coldPitch: false };
    return { actionable: false, reason: "Call with no promise or ask" };
  }
  if (signal.channel === "gcal") return { actionable: true, trigger: "manual_pull", coldPitch: false };
  if (ASK.test(signal.text)) return { actionable: true, trigger: "inbound_push", coldPitch: false };
  return { actionable: false, reason: "FYI, nothing asked" };
}
