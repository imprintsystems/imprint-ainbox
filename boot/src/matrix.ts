// The few Matrix calls boot needs: is the server up, create (or log in) the owner.
type Reply = { status: number; body: Record<string, unknown> };

async function call(base: string, method: string, path: string, body?: unknown): Promise<Reply> {
  const res = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

export async function serverUp(base: string): Promise<boolean> {
  try {
    return (await call(base, "GET", "/_matrix/client/versions")).status === 200;
  } catch {
    return false;
  }
}

export type Owner = { userId: string; accessToken: string };

/**
 * Register the owner with the registration token (user-interactive auth, two rounds). When the
 * owner already exists (boot stopped right after registering last time), log in with the same password.
 */
export async function registerOwner(base: string, registrationToken: string, password: string): Promise<Owner> {
  const body: Record<string, unknown> = { username: "owner", password, auth: { type: "m.login.registration_token", token: registrationToken } };
  let r = await call(base, "POST", "/_matrix/client/v3/register", body);
  if (r.status === 401 && typeof r.body.session === "string") {
    body.auth = { ...(body.auth as object), session: r.body.session };
    r = await call(base, "POST", "/_matrix/client/v3/register", body);
  }
  if (r.status === 200 && typeof r.body.access_token === "string") return { userId: String(r.body.user_id), accessToken: r.body.access_token };
  if (r.body.errcode === "M_USER_IN_USE") return loginOwner(base, password);
  throw new Error(`Owner registration failed: ${r.status} ${JSON.stringify(r.body)}`);
}

async function loginOwner(base: string, password: string): Promise<Owner> {
  const r = await call(base, "POST", "/_matrix/client/v3/login", { type: "m.login.password", identifier: { type: "m.id.user", user: "owner" }, password });
  if (r.status !== 200 || typeof r.body.access_token !== "string") throw new Error(`Owner login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return { userId: String(r.body.user_id), accessToken: r.body.access_token };
}
