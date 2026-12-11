import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertBridgeRequest, assertMatrixRequest } from "@/db/guards";
import { emptyStore } from "@/db/store";
import { cookieFields, parseCurl } from "./login";
import { STALE_MS, tryLock, unlock } from "./lock";

// The LinkedIn bridge's cookie step as it answered on 2026-12-09 (trimmed to the fields that matter).
const STEP = {
  url: "https://linkedin.com/login",
  fields: [
    { id: "fi.mau.linkedin.login.cookie_header", required: true, sources: [{ type: "request_header", name: "Cookie" }], pattern: "\\bJSESSIONID=[^;]+" },
    { id: "fi.mau.linkedin.login.x_li_track", required: true, sources: [{ type: "request_header", name: "X-LI-Track" }], pattern: "clientVersion" },
    { id: "fi.mau.linkedin.login.x_li_page_instance", required: true, sources: [{ type: "request_header", name: "X-LI-Page-Instance" }], pattern: "urn:li:page" },
    { id: "fi.mau.linkedin.login.header.user-agent", required: false, sources: [{ type: "request_header", name: "User-Agent" }, { type: "special", name: "x" }] },
  ],
};

const CURL = `curl 'https://www.linkedin.com/voyager/api/graphql?x=1' \\
  -H 'accept: application/json' \\
  -b 'bcookie="v=2&abc"; JSESSIONID="ajax:123"; li_at=SECRET' \\
  -H 'user-agent: Mozilla/5.0 (X11)' \\
  -H 'x-li-page-instance: urn:li:page:d_flagship3_feed;abc==' \\
  -H 'x-li-track: {"clientVersion":"1.13","osName":"web"}'`;

describe("LinkedIn sign-in from a pasted cURL", () => {
  it("reads headers and -b cookies", () => {
    const h = parseCurl(CURL);
    expect(h.cookie).toContain('JSESSIONID="ajax:123"');
    expect(h["x-li-track"]).toContain("clientVersion");
    expect(h["user-agent"]).toBe("Mozilla/5.0 (X11)");
  });

  it("also reads a cookie header and $'...' quoting", () => {
    const h = parseCurl(`curl $'https://www.linkedin.com/' -H $'Cookie: JSESSIONID=ajax:9; li_at=x' -H "X-LI-Track: {\\"clientVersion\\":1}"`);
    expect(h.cookie).toBe("JSESSIONID=ajax:9; li_at=x");
    expect(h["x-li-track"]).toContain("clientVersion");
  });

  it("fills the bridge's fields", () => {
    expect(cookieFields(STEP, parseCurl(CURL))).toEqual({
      "fi.mau.linkedin.login.cookie_header": expect.stringContaining("JSESSIONID"),
      "fi.mau.linkedin.login.x_li_track": expect.stringContaining("clientVersion"),
      "fi.mau.linkedin.login.x_li_page_instance": expect.stringContaining("urn:li:page"),
      "fi.mau.linkedin.login.header.user-agent": "Mozilla/5.0 (X11)",
    });
  });

  it("says what is missing in plain words", () => {
    expect(() => cookieFields(STEP, parseCurl("curl 'https://www.linkedin.com/' -b 'li_at=x'"))).toThrow(/missing Cookie, X-LI-Track, X-LI-Page-Instance/);
  });
});

describe("guards for Matrix and the bridges", () => {
  const store = emptyStore();

  it("allow reading, joining and the filter; block other writes", () => {
    expect(() => assertMatrixRequest(store, "GET", "/_matrix/client/v3/sync?since=x")).not.toThrow();
    expect(() => assertMatrixRequest(store, "POST", "/_matrix/client/v3/rooms/!a%3Ax/join")).not.toThrow();
    expect(() => assertMatrixRequest(store, "POST", "/_matrix/client/v3/user/%40owner%3Ax/filter")).not.toThrow();
    expect(() => assertMatrixRequest(store, "PUT", "/_matrix/client/v3/rooms/!a/state/m.room.name/")).toThrow(/needs your explicit approval/);
    expect(() => assertMatrixRequest(store, "POST", "/_matrix/client/v3/createRoom")).toThrow();
    expect(() => assertMatrixRequest(store, "PUT", "/_matrix/client/v3/rooms/!a/send/m.reaction/1")).toThrow();
  });

  it("send a message only when DRY_RUN is off", () => {
    const path = "/_matrix/client/v3/rooms/!a%3Ax/send/m.room.message/txn1";
    process.env.DRY_RUN = "true";
    expect(() => assertMatrixRequest(store, "PUT", path)).toThrow();
    process.env.DRY_RUN = "false";
    expect(() => assertMatrixRequest(store, "PUT", path)).not.toThrow();
    process.env.DRY_RUN = "true";
  });

  it("allow login and logout on the bridges, not other writes", () => {
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/login/start/qr")).not.toThrow();
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/login/step/l1/s1/display_and_wait")).not.toThrow();
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/logout/123")).not.toThrow();
    expect(() => assertBridgeRequest(store, "POST", "/_matrix/provision/v3/create_group")).toThrow();
    expect(() => assertBridgeRequest(store, "DELETE", "/_matrix/provision/v3/login/abc")).toThrow();
  });
});

describe("one first import at a time", () => {
  it("the first inbox gets the lock, others wait, stale locks are taken over", () => {
    const dir = mkdtempSync(join(tmpdir(), "locks-"));
    expect(tryLock(dir, "alice", 1000)).toEqual({ held: true });
    expect(tryLock(dir, "alice", 2000)).toEqual({ held: true });
    expect(tryLock(dir, "bob", 3000)).toEqual({ held: false, by: "alice", since: 1000 });
    unlock(dir, "bob");
    expect(tryLock(dir, "bob", 4000).held).toBe(false);
    unlock(dir, "alice");
    expect(tryLock(dir, "bob", 5000)).toEqual({ held: true });
    writeFileSync(join(dir, "import.lock"), JSON.stringify({ inbox: "bob", at: 0 }));
    expect(tryLock(dir, "carol", STALE_MS + 1)).toEqual({ held: true });
  });

  it("without a locks folder there is nothing to wait for", () => {
    expect(tryLock(null, "alice")).toEqual({ held: true });
  });
});
