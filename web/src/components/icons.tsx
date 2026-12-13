import { useState } from "react";
import type { Channel } from "@/engine/types";

const NAMES: Record<Channel | "gdrive", string> = {
  gmail: "Email",
  gcal: "Google Calendar",
  granola: "Granola",
  whatsapp: "WhatsApp",
  linkedin: "LinkedIn",
  slack: "Slack",
  attio: "Attio",
  gdrive: "Google Drive",
};

export function channelName(c: Channel | "gdrive") {
  return NAMES[c];
}

export function AppIcon({ app, size = 16 }: { app: Channel | "gdrive"; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", role: "img", "aria-label": NAMES[app] } as const;
  switch (app) {
    case "slack":
      return (
        <svg {...common} viewBox="0 0 124 124">
          <path d="M26.4 78.6c0 7.1-5.8 12.9-12.9 12.9S.6 85.7.6 78.6s5.8-12.9 12.9-12.9h12.9v12.9zm6.5 0c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9v32.3c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V78.6z" fill="#E01E5A" />
          <path d="M45.8 26.8c-7.1 0-12.9-5.8-12.9-12.9S38.7 1 45.8 1s12.9 5.8 12.9 12.9v12.9H45.8zm0 6.5c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H13.5C6.4 59.1.6 53.3.6 46.2s5.8-12.9 12.9-12.9h32.3z" fill="#36C5F0" />
          <path d="M97.6 46.2c0-7.1 5.8-12.9 12.9-12.9s12.9 5.8 12.9 12.9-5.8 12.9-12.9 12.9H97.6V46.2zm-6.5 0c0 7.1-5.8 12.9-12.9 12.9s-12.9-5.8-12.9-12.9V13.9C65.3 6.8 71.1 1 78.2 1s12.9 5.8 12.9 12.9v32.3z" fill="#2EB67D" />
          <path d="M78.2 97.9c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9-12.9-5.8-12.9-12.9V97.9h12.9zm0-6.5c-7.1 0-12.9-5.8-12.9-12.9s5.8-12.9 12.9-12.9h32.3c7.1 0 12.9 5.8 12.9 12.9s-5.8 12.9-12.9 12.9H78.2z" fill="#ECB22E" />
        </svg>
      );
    case "gmail":
      return (
        <svg {...common}>
          <rect x="2" y="5" width="20" height="14" rx="2" fill="#fff" stroke="#e5e5e5" />
          <path d="M3 6.5 12 13l9-6.5" fill="none" stroke="#EA4335" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M3 6.5V19" stroke="#4285F4" strokeWidth="2.2" />
          <path d="M21 6.5V19" stroke="#34A853" strokeWidth="2.2" />
        </svg>
      );
    case "gcal":
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="3" fill="#fff" stroke="#e5e5e5" />
          <path d="M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v2H3z" fill="#4285F4" />
          <text x="12" y="18" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#1a73e8" fontFamily="system-ui">31</text>
        </svg>
      );
    case "whatsapp":
      return (
        <svg {...common}>
          <path d="M12 2.5a9.5 9.5 0 0 0-8.2 14.3L2.5 21.5l4.8-1.3A9.5 9.5 0 1 0 12 2.5z" fill="#25D366" />
          <path d="M9.2 7.6c.3 0 .5 0 .7.5l.8 1.9c.1.2 0 .4-.1.6l-.6.7c-.1.1-.2.3 0 .5.6 1 1.5 1.9 2.6 2.5.2.1.4.1.5 0l.7-.8c.2-.2.4-.2.6-.1l1.8.9c.2.1.4.2.4.4 0 .6-.2 1.3-.8 1.7-.6.4-1.5.6-2.6.2a10 10 0 0 1-5.4-5.1c-.4-1-.3-2 .3-2.7.3-.3.6-.5 1-.5z" fill="#fff" />
        </svg>
      );
    case "linkedin":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="4" fill="#0A66C2" />
          <path d="M7 10v7M7 7v.01M11 17v-7m0 3.5c0-2 1.2-3.5 3-3.5s2.5 1.2 2.5 3.2V17" stroke="#fff" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "granola":
      return (
        <svg {...common}>
          <rect x="2" y="2" width="20" height="20" rx="5" fill="#3E5C2E" />
          <path d="M8 9.5h8M8 12.5h8M8 15.5h5" stroke="#E9F2C9" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      );
    case "attio":
      return (
        <svg {...common}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#111" stroke="rgba(255,255,255,0.35)" />
          <path d="M8 16.5 12 7l4 9.5M9.6 13h4.8" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" fill="none" />
        </svg>
      );
    case "gdrive":
      return (
        <svg {...common}>
          <path d="M8.5 3h7l6 10.5-3.5 6h-12L2.5 13.5z" fill="none" />
          <path d="M8.5 3 2.5 13.5 6 19.5l6-10.5z" fill="#0F9D58" />
          <path d="M15.5 3h-7l6 10.5h7z" fill="#FBBC04" />
          <path d="M6 19.5h12l3.5-6h-12z" fill="#4285F4" />
        </svg>
      );
  }
}

/** Someone's photo (Person.avatar, Snapshot.avatars), small and square, through the inbox. */
export const avatarUrl = (src: string) => `/api/media?src=${encodeURIComponent(src)}&avatar=1`;

/** A stable colour for someone known only by an id (a group's author). */
export function hueOf(id: string): number {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

/** Only a phone number: WhatsApp shows the name they set for themselves next to it ("~Alias"). */
export const isNumber = (name: string) => /^\+?[\d\s().-]{5,}$/.test(name.trim());

/** Their name; for someone known only by their number, the number and the name they set ("+41 79 … ~Anna"). */
export function Name({ name, alias }: { name: string; alias?: string }) {
  if (!alias || !isNumber(name)) return <>{name}</>;
  return (
    <>
      {name} <span className="font-normal text-muted" data-alias>~{alias}</span>
    </>
  );
}

/** Their photo when there is one (WhatsApp, LinkedIn, Slack), else their initial on their colour: from the name
 *  they set themselves when the name is only a number, and a silhouette when there is no letter at all. */
export function Avatar({ name, hue, size = 32, src, alias }: { name: string; hue: number; size?: number; src?: string; alias?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (src && broken !== src)
    return <img src={avatarUrl(src)} alt="" width={size} height={size} loading="lazy" onError={() => setBroken(src)} className="shrink-0 rounded-full bg-sunk object-cover" style={{ width: size, height: size }} aria-hidden data-avatar-photo />;
  const letter = (isNumber(name) ? (alias ?? "") : name).match(/\p{L}|\p{N}|\p{Extended_Pictographic}/u)?.[0];
  if (!letter)
    return (
      <span className="avatar inline-flex shrink-0 items-center justify-center rounded-full" style={{ width: size, height: size, "--hue": hue } as React.CSSProperties} aria-hidden data-avatar-silhouette>
        <svg width={size * 0.56} height={size * 0.56} viewBox="0 0 24 24" fill="currentColor">
          <circle cx="12" cy="8.5" r="4" />
          <path d="M4 20.5c1.3-3.8 4.3-5.8 8-5.8s6.7 2 8 5.8z" />
        </svg>
      </span>
    );
  return (
    <span
      className="avatar inline-flex shrink-0 items-center justify-center rounded-full font-medium"
      style={{ width: size, height: size, fontSize: size * 0.42, "--hue": hue } as React.CSSProperties}
      aria-hidden
    >
      {letter.toUpperCase()}
    </span>
  );
}
