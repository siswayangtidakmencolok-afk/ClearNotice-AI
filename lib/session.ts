import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Server-issued session identity. The cookie carries `<uuid>.<hmac>`; a session ID is accepted only
 * when its signature verifies, so a client cannot choose or guess another session's ID. A missing,
 * malformed, or forged cookie yields a fresh server-issued session that replaces the bad cookie.
 *
 * SESSION_SECRET signs the cookie. Without it, development uses a per-process random secret
 * (sessions reset when the server restarts); production refuses to issue sessions.
 */
export const SESSION_COOKIE = "clearnotice_session";
const MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let developmentSecret: string | undefined;

export class SessionConfigurationError extends Error {
  constructor() {
    super("Session signing is not configured on the server. Set SESSION_SECRET (at least 32 characters).");
    this.name = "SessionConfigurationError";
  }
}

function sessionSecret() {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 32) return configured;
  if (process.env.NODE_ENV === "production") throw new SessionConfigurationError();
  developmentSecret ??= randomBytes(32).toString("hex");
  return developmentSecret;
}

function sign(id: string) {
  return createHmac("sha256", sessionSecret()).update(id).digest("base64url");
}

export function signSessionId(id: string) {
  return `${id}.${sign(id)}`;
}

/** Returns the session ID only when the cookie value is well formed and correctly signed. */
export function verifySessionValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const separator = value.indexOf(".");
  if (separator < 0) return undefined;
  const id = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  if (!UUID.test(id)) return undefined;
  const expected = Buffer.from(sign(id));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? id.toLowerCase() : undefined;
}

function readCookie(request: Request) {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return undefined;
}

/** The verified session ID carried by the request's cookie, if any. */
export function verifiedSessionId(request: Request) {
  return verifySessionValue(readCookie(request));
}

export type RequestSession = { id: string; isNew: boolean };

/** Resolves the caller's verified session, or issues a new one (isNew) to be set on the response. */
export function resolveSession(request: Request): RequestSession {
  // Fail before any work is done if the cookie cannot be signed (production without SESSION_SECRET).
  sessionSecret();
  const verified = verifiedSessionId(request);
  return verified ? { id: verified, isNew: false } : { id: randomUUID(), isNew: true };
}

export function sessionCookieHeader(id: string) {
  return `${SESSION_COOKIE}=${signSessionId(id)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${MAX_AGE_SECONDS}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

/** Sets the signed cookie when the session was newly issued (including replacing a bad cookie). */
export function applySessionCookie<T extends { headers: Headers }>(response: T, session: RequestSession): T {
  if (session.isNew) response.headers.append("Set-Cookie", sessionCookieHeader(session.id));
  return response;
}
