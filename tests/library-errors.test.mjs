import test from "node:test";
import assert from "node:assert/strict";
import { libraryFailure } from "../lib/documents/library-errors.ts";

/**
 * Document library failures are reported as distinct, non-secret categories (Step L2a).
 * No test opens a network connection: route tests use an unset or malformed DATABASE_URL, which
 * fail before any request is made.
 */

const FAKE_DB_URL = "postgresql://someone:fake-password@ep-fake-host-pooler.example.neon.tech/db?sslmode=require";
/** Shape measured from @neondatabase/serverless 1.2.1 for a wrong password: NeonDbError, empty code, no status. */
const neonDbError = (message, extra = {}) => Object.assign(new Error(message), { name: "NeonDbError", code: "", severity: "", ...extra });
const leaks = (value) => /fake-password|ep-fake-host|someone|neon\.tech|password authentication|relation/i.test(JSON.stringify(value));

test("a wrong password (NeonDbError with an empty code) is an authentication failure", () => {
  const failure = libraryFailure(neonDbError("password authentication failed for user 'someone'"), true);
  assert.equal(failure.category, "authentication");
  assert.match(failure.error, /rejected the server's credentials/);
  assert.equal(leaks(failure), false);
});

test("SQLSTATE codes still decide when present", () => {
  assert.equal(libraryFailure(neonDbError("x", { code: "28P01" }), true).category, "authentication");
  assert.equal(libraryFailure(neonDbError("x", { code: "42P01" }), true).category, "schema_missing");
  assert.equal(libraryFailure(neonDbError("x", { code: "22P02" }), true).category, "query_failed");
});

test("missing tables without a code are a schema failure", () => {
  const failure = libraryFailure(neonDbError('relation "clearnotice_documents" does not exist'), true);
  assert.equal(failure.category, "schema_missing");
  assert.match(failure.error, /db\/migrations/);
  assert.equal(leaks(failure), false);
});

test("an unclassified database error is not reported as unreachable", () => {
  assert.equal(libraryFailure(neonDbError("something else went wrong"), true).category, "query_failed");
});

test("network failures are connection failures", () => {
  const timeout = Object.assign(new Error(`Error connecting to database: fetch failed ${FAKE_DB_URL}`), { cause: { code: "ETIMEDOUT" } });
  const dns = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
  for (const error of [timeout, dns]) {
    const failure = libraryFailure(error, true);
    assert.equal(failure.category, "connection");
    assert.equal(leaks(failure), false);
  }
});

test("configuration failures: unset and malformed DATABASE_URL", () => {
  assert.equal(libraryFailure(new Error("Document library is not configured."), false).category, "not_configured");
  assert.equal(libraryFailure(new Error("Database connection string format for `neon()` should be: postgresql://user:password@host.tld/dbname?option=value"), true).category, "invalid_connection_string");
});

test("route: GET /api/documents returns the category and one message, without network", async () => {
  const { GET } = await import("../app/api/documents/route.ts");
  const saved = process.env.DATABASE_URL;
  const logs = [];
  const warn = console.warn;
  console.warn = (...args) => logs.push(args.join(" "));
  try {
    delete process.env.DATABASE_URL;
    let response = await GET(new Request("http://localhost/api/documents"));
    let body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.category, "not_configured");
    assert.match(body.error, /DATABASE_URL is not set/);

    process.env.DATABASE_URL = "not a connection string";
    response = await GET(new Request("http://localhost/api/documents"));
    body = await response.json();
    assert.equal(response.status, 503);
    assert.equal(body.category, "invalid_connection_string");
    assert.equal(JSON.stringify(body).includes("not a connection string"), false);

    // One structured line per failure, symbolic fields only.
    const lines = logs.filter((line) => line.startsWith("[Document library failure]"));
    assert.equal(lines.length, 2);
    for (const line of lines) {
      const fields = JSON.parse(line.slice("[Document library failure] ".length));
      assert.deepEqual(Object.keys(fields).filter((key) => !["requestId", "operation", "category", "errorName", "errorCode", "httpStatus"].includes(key)), []);
    }
    assert.equal(logs.some((line) => line.includes("not a connection string")), false);
  } finally {
    console.warn = warn;
    if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
  }
});
