import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { doublePuppetRegistration, patchBridgeConfig, patchRegistration, sqliteFileUri } from "../src/bridges.ts";
import { layoutFromEnv } from "../src/layout.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const at = (port: number, dir: string) => ({ server: "ainbox.local", matrixUrl: "http://127.0.0.1:6167", port, dir });

describe.each([
  ["whatsapp", "whatsapp-default.yaml", 29318],
  ["linkedin", "linkedin-default.yaml", 29341],
] as const)("%s bridge config", (bridge, file, port) => {
  const cfg = parse(patchBridgeConfig(fixture(file), bridge, at(port + 5, `/data/${bridge}`)));

  it("talks to our own Matrix server and listens on this machine only", () => {
    expect(cfg.homeserver.address).toBe("http://127.0.0.1:6167");
    expect(cfg.homeserver.domain).toBe("ainbox.local");
    expect(cfg.appservice.address).toBe(`http://127.0.0.1:${port + 5}`);
    expect(cfg.appservice.hostname).toBe("127.0.0.1");
    expect(cfg.appservice.port).toBe(port + 5);
  });

  it("stores in SQLite inside its folder", () => {
    expect(cfg.database).toMatchObject({ type: "sqlite3-fk-wal", uri: `file:/data/${bridge}/bridge.db?_txlock=immediate` });
  });

  it("lets only the owner use the bridge", () => {
    expect(cfg.bridge.permissions).toEqual({ "@owner:ainbox.local": "admin" });
  });

  it("imports history, keeps encryption off, logs info to stdout", () => {
    expect(cfg.backfill.enabled).toBe(true);
    expect(cfg.encryption).toMatchObject({ allow: false, default: false });
    expect(cfg.logging).toEqual({ min_level: "info", writers: [{ type: "stdout", format: "json" }] });
  });

  it("follows the phone's archive and mute state, as the owner (double puppeting)", () => {
    const c = parse(patchBridgeConfig(fixture(file), bridge, { ...at(port, `/data/${bridge}`), doublePuppetToken: "dp-token" }));
    expect(c.network.archive_tag).toBe(bridge === "whatsapp" ? "m.lowpriority" : null);
    expect(c.bridge).toMatchObject({ tag_only_on_create: false, mute_only_on_create: false, only_bridge_tags: ["m.favourite", "m.lowpriority"] });
    expect(c.double_puppet.secrets).toEqual({ "ainbox.local": "as_token:dp-token" });
    expect(c.double_puppet.servers).toEqual({});
  });

  it("names the linked device on the owner's phone (WhatsApp only)", () => {
    const c = parse(patchBridgeConfig(fixture(file), bridge, { ...at(port, `/data/${bridge}`), deviceName: "Ainbox" }));
    if (bridge === "whatsapp") expect(c.network.os_name).toBe("Ainbox");
    else expect(c.network?.os_name).toBeUndefined();
  });

  it("gives the same result when applied again (every start)", () => {
    const once = patchBridgeConfig(fixture(file), bridge, at(port, `/data/${bridge}`));
    expect(patchBridgeConfig(once, bridge, at(port, `/data/${bridge}`))).toBe(once);
  });
});

describe("double puppeting registration", () => {
  it("lets a bridge act as the owner only, with no address of its own", () => {
    const r = parse(doublePuppetRegistration("ainbox.local", "tok", "hs"));
    expect(r).toMatchObject({ id: "doublepuppet", url: null, as_token: "tok", hs_token: "hs", rate_limited: false });
    expect(r.namespaces.users).toEqual([{ regex: "@owner:ainbox\\.local", exclusive: false }]);
    expect(new RegExp(r.namespaces.users[0].regex).test("@owner:ainbox.local")).toBe(true);
    expect(new RegExp(`^${r.namespaces.users[0].regex}$`).test("@someone:ainbox.local")).toBe(false);
  });
});

describe("registration", () => {
  it("keeps the tokens and points at the bridge's current port", () => {
    const reg = parse(patchRegistration("id: whatsapp\nurl: http://whatsapp:29318\nas_token: a\nhs_token: h\n", 30000));
    expect(reg).toMatchObject({ id: "whatsapp", url: "http://127.0.0.1:30000", as_token: "a", hs_token: "h" });
  });

  it("refuses a file that is not a registration", () => {
    expect(() => patchRegistration("hello: world\n", 1)).toThrow(/as_token/);
  });
});

describe("layout", () => {
  it("defaults to the server image's places", () => {
    const l = layoutFromEnv({});
    expect(l).toMatchObject({ dataDir: "/data", server: "ainbox.local", port: 8080, matrixPort: 6167, bridgePorts: { whatsapp: 29318, linkedin: 29341 } });
    expect(l.bin.tuwunel).toBe("/usr/bin/tuwunel");
  });

  it("takes other places and ports from the environment (the desktop app)", () => {
    const l = layoutFromEnv({ AINBOX_DATA: "/tmp/x", PORT: "9000", AINBOX_MATRIX_PORT: "7000", AINBOX_WHATSAPP_BIN: "/opt/wa" });
    expect(l).toMatchObject({ dataDir: "/tmp/x", port: 9000, matrixPort: 7000 });
    expect(l.bin.whatsapp).toBe("/opt/wa");
  });
});

describe("sqliteFileUri", () => {
  it("keeps Unix paths as they are", () => {
    expect(sqliteFileUri("/data/whatsapp/bridge.db")).toBe("file:/data/whatsapp/bridge.db");
  });
  it("gives Windows paths SQLite's file:///C:/ form", () => {
    expect(sqliteFileUri("C:\\Users\\A B\\AppData\\whatsapp/bridge.db")).toBe("file:///C:/Users/A%20B/AppData/whatsapp/bridge.db");
  });
});
