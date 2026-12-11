import { useEffect, useRef, useState } from "react";
import type { ArchivePayload, Artifact, BriefPayload, CrmPayload, OfferPayload, Payload } from "@/engine/types";
import { AppIcon } from "./icons";
import { Markdown, offerHtml } from "./markdown";

export function AutoText({ value, onChange, id, className = "", maxRows, placeholder, disabled, onKeyDown, onKeyUp }: { value: string; onChange: (v: string) => void; id?: string; className?: string; maxRows?: number; placeholder?: string; disabled?: boolean; onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>; onKeyUp?: React.KeyboardEventHandler<HTMLTextAreaElement> }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    const max = maxRows ? maxRows * 24 : Infinity;
    el.style.height = Math.min(el.scrollHeight, max) + "px";
  }, [value, maxRows]);
  return <textarea id={id} ref={ref} rows={1} placeholder={placeholder} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} onKeyDown={onKeyDown} onKeyUp={onKeyUp} className={`block w-full resize-none bg-transparent outline-none ${className}`} spellCheck />;
}

export function chipLabel(a: Artifact, p: Payload) {
  if (a.kind === "crm_update") {
    const c = p as CrmPayload;
    return `Attio · ${c.changes.length} change${c.changes.length === 1 ? "" : "s"}`;
  }
  if (a.kind === "offer_doc") return `${(p as OfferPayload).title}.pdf`;
  if (a.kind === "meeting_brief") return "Meeting brief";
  if (a.kind === "archive_cold_pitch") return `Archive “${(p as ArchivePayload).subject}”`;
  return a.primaryActionLabel;
}

export function ChipIcon({ a }: { a: Artifact }) {
  if (a.kind === "crm_update") return <AppIcon app="attio" size={14} />;
  if (a.kind === "meeting_brief") return <AppIcon app="gcal" size={14} />;
  if (a.kind === "archive_cold_pitch") return <AppIcon app="gmail" size={14} />;
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

export function CrmEditor({ value, onChange }: { value: CrmPayload; onChange: (p: CrmPayload) => void }) {
  return (
    <div>
      <table className="w-full text-[14px]">
        <tbody>
          {value.changes.map((c, i) => (
            <tr key={c.field}>
              <td className="w-36 py-1 pr-3 text-muted">{c.field}</td>
              <td className="py-1 pr-2 text-faint line-through decoration-faint/50">{c.from ?? "-"}</td>
              <td className="w-5 text-faint">→</td>
              <td className="py-1">
                <input value={c.to} onChange={(e) => onChange({ ...value, changes: value.changes.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)) })} className="w-full bg-transparent font-medium outline-none" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {value.note && <p className="mt-1 text-[13px] text-muted">Note: {value.note}</p>}
    </div>
  );
}

export function OfferEditor({ value, onChange }: { value: OfferPayload; onChange: (p: OfferPayload) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="mb-2 flex gap-3 text-[13px] text-muted">
        <button onClick={() => setEditing(!editing)} className="hover:text-ink">{editing ? "Preview" : "Edit"}</button>
        <button
          onClick={() => {
            const w = window.open("", "_blank");
            if (w) {
              w.document.write(offerHtml(value.docMd));
              w.document.close();
            }
          }}
          className="hover:text-ink"
        >
          Export PDF
        </button>
      </div>
      <div className="rounded-lg bg-surface px-5 py-4 text-[14px]">
        {editing ? <AutoText value={value.docMd} onChange={(docMd) => onChange({ ...value, docMd })} className="text-[14px] leading-relaxed" /> : <Markdown text={value.docMd} />}
      </div>
    </div>
  );
}

export function BriefView({ value }: { value: BriefPayload }) {
  return <ul className="list-disc space-y-1.5 pl-5 text-[14px]">{value.bullets.map((b) => <li key={b}>{b}</li>)}</ul>;
}
