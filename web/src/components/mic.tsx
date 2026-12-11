import { useRef, useState } from "react";

type Rec = { start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; interimResults: boolean; lang: string };

function recognizer(): Rec | null {
  const w = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  const C = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  return C ? new C() : null;
}

export function HoldToTalk({ onInstruction, compact = false }: { onInstruction: (text: string) => void; compact?: boolean }) {
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState("");
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const rec = useRef<Rec | null>(null);
  const text = useRef("");

  const start = () => {
    const r = recognizer();
    if (!r) return setTyping(true);
    text.current = "";
    r.interimResults = true;
    r.lang = "en-US";
    r.onresult = (e) => {
      text.current = Array.from(e.results).map((x) => x[0].transcript).join(" ");
      setHeard(text.current);
    };
    r.onend = () => {
      setListening(false);
      if (text.current.trim()) onInstruction(text.current.trim());
      setHeard("");
    };
    rec.current = r;
    setListening(true);
    r.start();
  };
  const stop = () => rec.current?.stop();

  return (
    <div className="relative">
      <button
        type="button"
        onPointerDown={(e) => {
          e.preventDefault();
          start();
        }}
        onPointerUp={stop}
        onPointerLeave={() => listening && stop()}
        className={`flex select-none items-center gap-2 rounded-full ${compact ? "h-9 w-9 justify-center" : "h-9 px-3.5"} ${listening ? "bg-warn text-ground" : "bg-sunk text-ink"}`}
        aria-label="Hold to talk"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
        {!compact && <span className="text-[13px]">{listening ? "Listening" : "Hold to talk"}</span>}
      </button>
      {listening && heard && (
        <div className="absolute bottom-full left-1/2 mb-2 w-64 -translate-x-1/2 rounded-xl bg-ink px-3 py-2 text-[13px] text-ground">{heard}</div>
      )}
      {typing && (
        <form
          className="absolute bottom-full right-0 z-20 mb-2 flex w-80 gap-2 rounded-xl border border-line bg-surface p-2 shadow-lg"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) onInstruction(typed.trim());
            setTyped("");
            setTyping(false);
          }}
        >
          <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Push to Friday and drop the discount" className="min-w-0 flex-1 bg-transparent px-2 text-[14px] outline-none" />
          <button className="rounded-full bg-accent px-3 py-1 text-[13px] text-accent-ink">Apply</button>
        </form>
      )}
    </div>
  );
}
