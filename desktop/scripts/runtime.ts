// Puts together what the desktop app runs in the background, in src-tauri/runtime/ (bundled as a
// resource): Node, the Matrix server and the two bridges, and the inbox itself (boot, backend, web).
//   node scripts/runtime.ts [linux-x64 | linux-arm64 | darwin-arm64 | win32-x64]   (default: this machine)
// Linux: the Matrix server and the bridges are copied out of the same pinned images as the server's
// Dockerfile (needs Docker), so the app and the server run the same builds.
// macOS (Apple Silicon): the bridges' own release builds, checked against their sha256sums, with the libolm
// they load compiled beside them (needs CMake); the
// Matrix server has no macOS build, so CI compiles it and passes its path as AINBOX_TUWUNEL_MACOS.
// Windows: nobody publishes Windows builds of these three, so they are compiled from the same tags
// (see the README) and AINBOX_WINDOWS_BINS names the folder holding tuwunel.exe, mautrix-whatsapp.exe and
// mautrix-linkedin.exe.
// Node comes from nodejs.org, checked against SHASUMS256.txt. Downloads are kept in .cache/.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:os";
import { dirname, join } from "node:path";

const NODE_VERSION = "v24.24.0";
const BRIDGE_TAG = "v0.2611.0"; // = v26.11, the same release as the server's pinned images
const OLM_VERSION = "3.2.16"; // what the bridges' macOS builds were linked against
// Matrix's GitLab sits behind Cloudflare, which answers CI runners 406; Debian's copy is the fallback (its
// +dfsg tarball only drops prebuilt files the build doesn't use: two DLLs, a gradle jar, doctest).
const OLM_SOURCES = [
  { url: `https://gitlab.matrix.org/matrix-org/olm/-/archive/${OLM_VERSION}/olm-${OLM_VERSION}.tar.gz`, name: `olm-${OLM_VERSION}.tar.gz`, sha256: "1e90f9891009965fd064be747616da46b232086fe270b77605ec9bda34272a68" },
  { url: `https://deb.debian.org/debian/pool/main/o/olm/olm_${OLM_VERSION}+dfsg.orig.tar.xz`, name: `olm_${OLM_VERSION}+dfsg.orig.tar.xz`, sha256: "049655f24e4b18beb62b5a4147c0e18c2b3600b56d6db86ab2c8893f8a3810d9" },
];

const here = dirname(import.meta.dirname);
const repo = dirname(here);
const out = join(here, "src-tauri", "runtime");
const cache = join(here, ".cache");
const target = process.argv[2] ?? `${platform()}-${arch() === "x64" ? "x64" : arch()}`;
if (!["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"].includes(target)) throw new Error(`Unsupported target ${target} (linux-x64, linux-arm64, darwin-arm64, win32-x64)`);
const [os, cpu] = target.split("-") as ["linux" | "darwin" | "win32", "x64" | "arm64"];

const run = (cmd: string, args: string[], cwd = repo) => execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"] }).toString();
// Windows' own bsdtar reads zips; Git's GNU tar, often first on PATH, does not.
const tar = platform() === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
const sha256 = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

async function download(url: string, file: string) {
  if (existsSync(file)) return file;
  mkdirSync(dirname(file), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  writeFileSync(`${file}.part`, Buffer.from(await res.arrayBuffer()));
  copyFileSync(`${file}.part`, file);
  rmSync(`${file}.part`);
  return file;
}

/** A file whose checksum must be listed (sha256sum format) in `sums`. */
async function checked(url: string, name: string, sums: string) {
  const file = await download(url, join(cache, name));
  const want = sums.split("\n").find((l) => l.trim().endsWith(` ${name}`) || l.trim().endsWith(`*${name}`))?.split(/\s+/)[0];
  if (!want) throw new Error(`${name} is not in the published checksums`);
  if (sha256(file) !== want) {
    rmSync(file);
    throw new Error(`${name}: checksum mismatch, deleted; try again`);
  }
  return file;
}

async function node() {
  const dir = `node-${NODE_VERSION}-${os === "win32" ? "win" : os}-${cpu}`;
  const name = os === "win32" ? `${dir}.zip` : `${dir}.tar.xz`;
  const sums = await (await fetch(`https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt`)).text();
  const file = await checked(`https://nodejs.org/dist/${NODE_VERSION}/${name}`, name, sums);
  mkdirSync(join(out, "bin"), { recursive: true });
  if (os === "win32") run(tar, ["-xf", file, "-C", join(out, "bin"), "--strip-components=1", `${dir}/node.exe`]);
  else run(tar, ["-xJf", file, "-C", join(out, "bin"), "--strip-components=2", `${dir}/bin/node`]);
}

/** The pinned images of the server's Dockerfile: the same builds on the server and in the app. */
function pinnedImages(): Record<"tuwunel" | "whatsapp" | "linkedin", string> {
  const df = readFileSync(join(repo, "Dockerfile"), "utf8");
  const of = (stage: string) => df.match(new RegExp(`^FROM (\\S+) AS ${stage}$`, "m"))?.[1] ?? (() => { throw new Error(`No ${stage} image in the Dockerfile`); })();
  return { tuwunel: of("tuwunel"), whatsapp: of("whatsapp"), linkedin: of("linkedin") };
}

function fromImage(image: string, path: string, dest: string) {
  // --platform only for the other CPU: Docker refuses it on a digest it already holds for this one.
  const host = arch() === "x64" ? "x64" : arch();
  const id = run("docker", ["create", ...(host === cpu ? [] : ["--platform", `linux/${cpu === "x64" ? "amd64" : "arm64"}`]), image]).trim();
  try {
    run("docker", ["cp", `${id}:${path}`, dest]);
  } finally {
    run("docker", ["rm", id]);
  }
  chmodSync(dest, 0o755);
}

async function servers() {
  const bin = join(out, "bin");
  if (os === "linux") {
    const img = pinnedImages();
    fromImage(img.tuwunel, "/usr/bin/tuwunel", join(bin, "tuwunel"));
    fromImage(img.whatsapp, "/usr/bin/mautrix-whatsapp", join(bin, "mautrix-whatsapp"));
    fromImage(img.linkedin, "/usr/bin/mautrix-linkedin", join(bin, "mautrix-linkedin"));
    return;
  }
  if (os === "win32") {
    const from = process.env.AINBOX_WINDOWS_BINS;
    const names = ["tuwunel", "mautrix-whatsapp", "mautrix-linkedin"].map((n) => `${n}.exe`);
    const missing = names.filter((n) => !from || !existsSync(join(from, n)));
    if (missing.length) throw new Error(`No Windows builds of ${missing.join(", ")}: compile them (desktop/README.md) and set AINBOX_WINDOWS_BINS to their folder`);
    for (const n of names) copyFileSync(join(from!, n), join(bin, n));
    return;
  }
  for (const b of ["whatsapp", "linkedin"]) {
    const base = `https://github.com/mautrix/${b}/releases/download/${BRIDGE_TAG}`;
    const sums = await (await fetch(`${base}/sha256sums.txt`)).text();
    const name = `mautrix-${b}-darwin-arm64`;
    copyFileSync(await checked(`${base}/${name}`, name, sums), join(bin, `mautrix-${b}`));
    chmodSync(join(bin, `mautrix-${b}`), 0o755);
  }
  await libolm();
  const tuwunel = process.env.AINBOX_TUWUNEL_MACOS;
  if (!tuwunel || !existsSync(tuwunel)) throw new Error("Tuwunel has no macOS build: compile it (cargo build --release in matrix-construct/tuwunel, see .github/workflows/desktop.yml) and set AINBOX_TUWUNEL_MACOS");
  copyFileSync(tuwunel, join(bin, "tuwunel"));
  chmodSync(join(bin, "tuwunel"), 0o755);
}

/**
 * The bridges' macOS builds load @rpath/libolm.3.dylib, looked for next to them first, then in Homebrew
 * (which no longer has it). Compiled from the version they were linked against, placed beside them.
 */
async function libolm() {
  let file: string | undefined;
  for (const s of OLM_SOURCES) {
    try {
      file = await checked(s.url, s.name, `${s.sha256}  ${s.name}`);
      break;
    } catch (e) {
      console.warn(`libolm: ${(e as Error).message}`);
    }
  }
  if (!file) throw new Error("libolm: no source could be downloaded");
  const src = join(cache, `olm-${OLM_VERSION}`);
  const build = join(src, "build");
  rmSync(src, { recursive: true, force: true });
  run(tar, ["-xf", file, "-C", cache]);
  // List's copy assignment increments a const pointer, which current Clang refuses even uninstantiated.
  const list = join(src, "include", "olm", "list.hh");
  const fixed = readFileSync(list, "utf8").replace("T * const other_pos = other._data;", "T const * other_pos = other._data;").replace("*this_pos = *other;", "*this_pos = *other_pos;");
  writeFileSync(list, fixed);
  run("cmake", ["-S", src, "-B", build, "-DCMAKE_BUILD_TYPE=Release", "-DOLM_TESTS=OFF", "-DCMAKE_POLICY_VERSION_MINIMUM=3.5", "-DCMAKE_OSX_ARCHITECTURES=arm64", "-DCMAKE_OSX_DEPLOYMENT_TARGET=13.0"]);
  run("cmake", ["--build", build, "--parallel"]);
  copyFileSync(join(build, "libolm.3.dylib"), join(out, "bin", "libolm.3.dylib"));
  run("install_name_tool", ["-id", "@rpath/libolm.3.dylib", join(out, "bin", "libolm.3.dylib")]);
}

/** boot, the backend (each one file, no node_modules) and the web app. */
function inbox() {
  const app = join(out, "app");
  mkdirSync(app, { recursive: true });
  // esbuild's own launcher, through Node on Windows: .bin/esbuild is a shell script, which Windows can't start.
  // Elsewhere esbuild's install replaces bin/esbuild with the native binary, which Node can't read: run it as is.
  const esbuildBin = join(repo, "backend", "node_modules", "esbuild", "bin", "esbuild");
  const esbuild = (args: string[]) => (platform() === "win32" ? run(process.execPath, [esbuildBin, ...args]) : run(esbuildBin, args));
  // Some dependencies still call require(): give the ESM bundle one.
  const banner = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);";
  esbuild(["backend/src/server.ts", "--bundle", "--platform=node", "--format=esm", "--target=node24", `--outfile=${join(app, "server.js")}`, "--log-level=warning", `--banner:js=${banner}`, "--tsconfig=backend/tsconfig.json"]);
  esbuild(["boot/src/main.ts", "--bundle", "--platform=node", "--format=esm", "--target=node24", `--outfile=${join(app, "boot.mjs")}`, "--log-level=warning", `--banner:js=${banner}`]);
  // npx is npx.cmd on Windows, which only a shell can start.
  execFileSync("npx", ["-y", "pnpm@10.24.0", "--filter", "@ainbox/web", "build"], { cwd: repo, stdio: ["ignore", "pipe", "inherit"], shell: platform() === "win32" });
  cpSync(join(repo, "web", "dist"), join(app, "web"), { recursive: true });
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await node();
await servers();
inbox();
writeFileSync(join(out, "manifest.json"), JSON.stringify({ target, node: NODE_VERSION, bridges: BRIDGE_TAG, images: os === "linux" ? pinnedImages() : undefined, builtAt: new Date().toISOString() }, null, 2));
console.log(`runtime for ${target} in ${out}`);
