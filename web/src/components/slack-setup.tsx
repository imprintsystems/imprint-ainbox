// A self-hosted inbox without a Slack app: how to make one (5 minutes), with a ready manifest that has this
// inbox's callback in it. The app is the owner's own: Imprint is not involved and can't see anything.
import { useState } from "react";

const SCOPES = ["im:history", "im:read", "mpim:history", "mpim:read", "users:read", "users:read.email", "search:read", "chat:write"];

export function slackManifest(origin: string): string {
  return [
    "display_information:",
    "  name: Imprint Inbox (self-hosted)",
    "  description: Your Slack direct messages and mentions in your own Imprint inbox",
    "oauth_config:",
    "  redirect_urls:",
    `    - ${origin}/api/slack/callback`,
    "  scopes:",
    "    user:",
    ...SCOPES.map((s) => `      - ${s}`),
    "settings:",
    "  org_deploy_enabled: false",
    "  socket_mode_enabled: false",
    "  token_rotation_enabled: false",
    "",
  ].join("\n");
}

export function SlackSetup({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  const manifest = slackManifest(window.location.origin);
  if (!open)
    return (
      <button onClick={() => setOpen(true)} className={`text-[12px] text-ink underline ${className}`} data-slack-setup>
        Set up Slack (5 minutes)
      </button>
    );
  return (
    <div className={`text-[12px] text-muted ${className}`} data-slack-setup-open>
      <p>Slack needs an app of your own for this inbox (it's yours: nobody else, Imprint included, can use it).</p>
      <ol className="mt-1.5 list-decimal space-y-1 pl-4">
        <li>
          Open{" "}
          <a href="https://api.slack.com/apps?new_app=1" target="_blank" rel="noopener noreferrer" className="text-ink underline">
            api.slack.com/apps
          </a>{" "}
          → Create New App → <b>From a manifest</b>, pick your workspace, and paste this:
        </li>
      </ol>
      <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-sunk px-3 py-2 font-mono text-[11px] text-ink" data-manifest>{manifest}</pre>
      <button onClick={() => void navigator.clipboard?.writeText(manifest)} className="mt-1 text-[12px] text-faint hover:text-ink">
        Copy
      </button>
      <ol start={2} className="mt-1.5 list-decimal space-y-1 pl-4">
        <li>Create the app. Under Basic Information, copy the <b>Client ID</b>.</li>
        <li>
          Start the inbox with <code className="rounded bg-sunk px-1">SLACK_CLIENT_ID=&lt;that id&gt;</code> (and <code className="rounded bg-sunk px-1">PUBLIC_URL={window.location.origin}</code>), then come back here.
        </li>
      </ol>
    </div>
  );
}
