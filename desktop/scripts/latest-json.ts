// The desktop app's update manifest (latest.json), from the signed packages of one release.
//   node scripts/latest-json.ts <folder with the packages and their .sig> <version> <download base URL>
// e.g. node scripts/latest-json.ts dist 0.2.0 https://github.com/imprintsystems/imprint-ainbox/releases/download/v0.2.0
// The app asks for {os}-{arch}-{bundle} first, then {os}-{arch}: AppImage and the Mac app also get the
// short key, so a .deb install never gets an AppImage by mistake (it has its own key).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, version, base] = process.argv.slice(2);
if (!dir || !version || !base) throw new Error("usage: latest-json.ts <folder> <version> <base URL>");

const KINDS: { suffix: string; key: string; short?: string }[] = [
  { suffix: "_amd64.AppImage", key: "linux-x86_64-appimage", short: "linux-x86_64" },
  { suffix: "_aarch64.AppImage", key: "linux-aarch64-appimage", short: "linux-aarch64" },
  { suffix: "_amd64.deb", key: "linux-x86_64-deb" },
  { suffix: "_arm64.deb", key: "linux-aarch64-deb" },
  { suffix: ".app.tar.gz", key: "darwin-aarch64-app", short: "darwin-aarch64" },
];

const files = readdirSync(dir);
const platforms: Record<string, { signature: string; url: string }> = {};
for (const f of files) {
  const kind = KINDS.find((k) => f.endsWith(k.suffix));
  if (!kind) continue;
  if (!files.includes(`${f}.sig`)) throw new Error(`${f} has no ${f}.sig: build with TAURI_SIGNING_PRIVATE_KEY set`);
  const entry = { signature: readFileSync(join(dir, `${f}.sig`), "utf8").trim(), url: `${base.replace(/\/+$/, "")}/${encodeURIComponent(f)}` };
  platforms[kind.key] = entry;
  if (kind.short) platforms[kind.short] = entry;
}
if (!Object.keys(platforms).length) throw new Error(`No signed package in ${dir}`);
writeFileSync(join(dir, "latest.json"), JSON.stringify({ version, notes: `Imprint ${version}`, pub_date: new Date().toISOString(), platforms }, null, 2));
console.log(`latest.json for ${version}: ${Object.keys(platforms).join(", ")}`);
