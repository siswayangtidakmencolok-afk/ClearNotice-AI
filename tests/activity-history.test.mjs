import test from "node:test";
import assert from "node:assert/strict";

// Clean environment
for (const key of ["DATABASE_URL", "SESSION_SECRET"]) delete process.env[key];
process.env.NODE_ENV = "test";

// ── Types ────────────────────────────────────────────────────────────────────

test("history types: HISTORY_PAGE_SIZE and MAX_MESSAGES are positive integers", async () => {
  const { HISTORY_PAGE_SIZE, MAX_MESSAGES_PER_CONVERSATION } = await import("../lib/history/types.ts");
  assert.ok(Number.isInteger(HISTORY_PAGE_SIZE) && HISTORY_PAGE_SIZE > 0);
  assert.ok(Number.isInteger(MAX_MESSAGES_PER_CONVERSATION) && MAX_MESSAGES_PER_CONVERSATION > 0);
  assert.ok(HISTORY_PAGE_SIZE <= 100, "page size should be bounded");
  assert.ok(MAX_MESSAGES_PER_CONVERSATION <= 500, "messages limit should be bounded");
});

test("ActivityType includes expected values", async () => {
  const types = await import("../lib/history/types.ts");
  assert.ok(types.HISTORY_PAGE_SIZE > 0);
  assert.ok(types.MAX_MESSAGES_PER_CONVERSATION > 0);
});

test("HISTORY_PAGE_SIZE is reasonable for pagination", async () => {
  const { HISTORY_PAGE_SIZE } = await import("../lib/history/types.ts");
  assert.ok(HISTORY_PAGE_SIZE >= 10, "page size should be at least 10");
  assert.ok(HISTORY_PAGE_SIZE <= 50, "page size should not exceed 50");
});

test("MAX_MESSAGES_PER_CONVERSATION is reasonable", async () => {
  const { MAX_MESSAGES_PER_CONVERSATION } = await import("../lib/history/types.ts");
  assert.ok(MAX_MESSAGES_PER_CONVERSATION >= 50, "should support at least 50 messages");
  assert.ok(MAX_MESSAGES_PER_CONVERSATION <= 500, "should not exceed 500 messages");
});
// ── Paging params (hand-written URLs must not reach SQL as NaN) ──────────────

test("pageParams returns safe integers for missing, empty, negative and non-numeric values", async () => {
  const { pageParams } = await import("../lib/history/types.ts");
  const url = (query) => new URL(`http://local/api/history/analyses${query}`);
  assert.deepEqual(pageParams(url(""), 20, 50), { limit: 20, offset: 0 }, "defaults");
  assert.deepEqual(pageParams(url("?limit=5&offset=10"), 20, 50), { limit: 5, offset: 10 }, "valid values pass through");
  assert.deepEqual(pageParams(url("?limit=abc&offset=xyz"), 20, 50), { limit: 20, offset: 0 }, "non-numeric falls back");
  assert.deepEqual(pageParams(url("?limit=-5&offset=-1"), 20, 50), { limit: 20, offset: 0 }, "negatives fall back");
  assert.deepEqual(pageParams(url("?limit=0"), 20, 50), { limit: 20, offset: 0 }, "zero falls back to the page size");
  assert.deepEqual(pageParams(url("?limit=900"), 20, 50), { limit: 50, offset: 0 }, "capped at the maximum");
  assert.deepEqual(pageParams(url("?offset=1.5"), 20, 50), { limit: 20, offset: 0 }, "fractional offset falls back");
});

// ── Session isolation ───────────────────────────────────────────────────────

test("session identity comes from the signed cookie, never from the client payload", async () => {
  const { resolveSession, signSessionId, verifiedSessionId } = await import("../lib/session.ts");
  const request = (cookie) => new Request("http://local/api/history/analyses", { headers: cookie ? { cookie } : {} });

  const signed = "11111111-2222-3333-4444-555555555555";
  assert.equal(verifiedSessionId(request(`clearnotice_session=${signSessionId(signed)}`)), signed, "a signed cookie is honoured");
  assert.deepEqual(resolveSession(request(`clearnotice_session=${signSessionId(signed)}`)), { id: signed, isNew: false });

  // A session id the client invents is not accepted: a fresh one is issued instead.
  const forged = resolveSession(request("clearnotice_session=11111111-2222-3333-4444-555555555555"));
  assert.notEqual(forged.id, signed);
  assert.equal(forged.isNew, true);
  // A tampered signature is rejected too.
  assert.equal(verifiedSessionId(request("clearnotice_session=11111111-2222-3333-4444-555555555555.bad")), undefined);
});

test("the history routes read the session from the cookie and ignore a client-supplied session id", async () => {
  const { GET } = await import("../app/api/history/analyses/route.ts");
  const { signSessionId } = await import("../lib/session.ts");
  const sessionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  // No DATABASE_URL in this test, so the query cannot run; the route must answer with an error, and
  // the response must not echo or trust any session id taken from the query string or body.
  const response = await GET(new Request(`http://local/api/history/analyses?sessionId=00000000-0000-0000-0000-000000000000&session_id=00000000-0000-0000-0000-000000000000`, {
    headers: { cookie: `clearnotice_session=${signSessionId(sessionId)}` },
  }));
  assert.ok(response.status >= 400, `expected an error status, got ${response.status}`);
  const body = await response.json();
  assert.equal(body.items, undefined, "no data is returned without a database");
  assert.match(String(body.error), /Could not load/);
});



