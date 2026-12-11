// The company the owner writes for: asked at onboarding, editable in Memory. Drafts use it and
// leave a [gap] for anything about the owner's work it doesn't say.
import { useState } from "react";
import type { Role } from "@/engine/types";

const HINT: Record<Role, { name: string; about: string }> = {
  investor: { name: "Fund name", about: "What you invest in: stage, sectors, cheque size, and what you can offer founders." },
  founder: { name: "Company name", about: "What you build, for whom, and where you are now: customers, raising, hiring." },
  gtm: { name: "Company name", about: "What you sell, to whom, and what a first step with you looks like." },
};

export const field = "w-full rounded-xl bg-surface px-4 py-3 text-[15px] outline-none";

export function CompanyFields({ role, company, about, onCompany, onAbout, className = field }: { role?: Role; company: string; about: string; onCompany: (v: string) => void; onAbout: (v: string) => void; className?: string }) {
  const hint = HINT[role ?? "founder"];
  return (
    <>
      <label className="mt-8 block text-[13px] text-muted" htmlFor="owner-company">{hint.name}</label>
      <input id="owner-company" value={company} onChange={(e) => onCompany(e.target.value)} maxLength={80} autoComplete="organization" className={`mt-2 ${className}`} />
      <label className="mt-6 block text-[13px] text-muted" htmlFor="owner-about">What it does</label>
      <textarea id="owner-about" value={about} onChange={(e) => onAbout(e.target.value)} maxLength={1500} rows={4} placeholder={hint.about} className={`mt-2 resize-y ${className}`} />
      <p className="mt-2 text-[12px] text-faint">Drafts use this when someone asks about your work. Anything it doesn't say is left for you to fill in.</p>
    </>
  );
}

/** Memory → How you write (work): the same fields, saved on demand. */
export function CompanyCard({ role, company, about, save }: { role?: Role; company: string; about: string; save: (company: string, about: string) => Promise<unknown> }) {
  const [c, setC] = useState(company);
  const [a, setA] = useState(about);
  const [saved, setSaved] = useState(false);
  const changed = c.trim() !== company || a.trim() !== about;
  return (
    <div className="mt-3 rounded-2xl border border-line px-4 pb-4">
      <CompanyFields role={role} company={c} about={a} onCompany={(v) => (setC(v), setSaved(false))} onAbout={(v) => (setA(v), setSaved(false))} className="w-full rounded-xl bg-sunk px-4 py-3 text-[15px] outline-none" />
      <div className="mt-3 flex items-center justify-end gap-3">
        {saved && !changed && <span className="text-[13px] text-muted">Saved</span>}
        <button disabled={!changed} onClick={async () => (await save(c, a), setSaved(true))} className="rounded-full bg-ink px-4 py-1.5 text-[13px] text-ground disabled:opacity-30">Save</button>
      </div>
    </div>
  );
}
