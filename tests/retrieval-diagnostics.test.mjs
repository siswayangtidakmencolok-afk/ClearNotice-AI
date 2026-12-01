import test from "node:test";
import assert from "node:assert/strict";
import {
  isDiagnosticsEnabled, withRetrievalDiagnostics, logRetrievalDiagnostic, geminiEmbeddingDiagnostic,
  astraConnectionDiagnostic, astraHttpDiagnostic, astraDataApiErrorCode, neonDiagnostic, retrievalConfigPresence,
} from "../lib/ai/retrieval-diagnostics.ts";
import { retrieveAstraChunks, AstraRagError } from "../lib/ai/astra-rag.ts";

const FAKE_TOKEN = "AstraCS:fake-test-token-0000";
const FAKE_DB_URL = "postgresql://user:fake-password@ep-secret-host.neon.tech/db";
const FAKE_KEY = "AIzaFakeKeyForTests000";
const on = { CLEARNOTICE_DIAGNOSTICS: "true", CONTEXT: "branch-deploy" };

test("Diagnostic gate: on only with the flag and a confirmed non-production context", () => {
  assert.equal(isDiagnosticsEnabled(on), true);
  assert.equal(isDiagnosticsEnabled({ ...on, CONTEXT: "deploy-preview" }), true);
  assert.equal(isDiagnosticsEnabled({ ...on, CONTEXT: "production" }), false);
  assert.equal(isDiagnosticsEnabled({ ...on, CONTEXT: "something-else" }), false);
  assert.equal(isDiagnosticsEnabled({ CLEARNOTICE_DIAGNOSTICS: "true", NODE_ENV: "production" }), false, "unknown context stays off");
  assert.equal(isDiagnosticsEnabled({ CLEARNOTICE_DIAGNOSTICS: "true" }), false);
  assert.equal(isDiagnosticsEnabled({ CLEARNOTICE_DIAGNOSTICS: "true", NODE_ENV: "development" }), true);
  for (const flag of [undefined, "false", "1", "TRUE"]) assert.equal(isDiagnosticsEnabled({ CONTEXT: "branch-deploy", CLEARNOTICE_DIAGNOSTICS: flag }), false);
});

test("Normal response is returned unchanged (same object) when diagnostics are off", () => {
  const body = { error: "The knowledge sources are currently unavailable.", category: "retrieval_unavailable", sources: { astra: "unavailable", uploadedDocuments: "unavailable" } };
  const failures = [{ source: "astra", stage: "astra_http", category: "authentication", httpStatus: 401 }];
  for (const env of [{}, { ...on, CONTEXT: "production" }, { CLEARNOTICE_DIAGNOSTICS: "true" }]) {
    const result = withRetrievalDiagnostics(body, failures, env);
    assert.equal(result, body);
    assert.equal("diagnostics" in result, false);
  }
  const enabled = withRetrievalDiagnostics(body, failures, { ...on, ASTRA_DB_APPLICATION_TOKEN: FAKE_TOKEN, DATABASE_URL: FAKE_DB_URL });
  assert.deepEqual(enabled.diagnostics.failures, failures);
  assert.equal(enabled.diagnostics.config.ASTRA_DB_APPLICATION_TOKEN, "SET");
  assert.equal(enabled.diagnostics.config.GEMINI_API_KEY, "NOT SET");
  const text = JSON.stringify(enabled);
  assert.doesNotMatch(text, /fake-test-token|fake-password|ep-secret-host/);
});

test("Structured log follows the gate and never contains secrets", () => {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => lines.push(args.join(" "));
  try {
    const diagnostic = { source: "neon", stage: "neon_schema", category: "schema_missing_or_mismatched", errorCode: "42P01" };
    logRetrievalDiagnostic("req-1", diagnostic, {});
    logRetrievalDiagnostic("req-1", diagnostic, { ...on, CONTEXT: "production" });
    assert.equal(lines.length, 0);
    logRetrievalDiagnostic("req-1", diagnostic, on);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /"stage":"neon_schema"/);
  } finally { console.warn = original; }
});

test("Sanitization: raw messages, URLs and unsafe codes never reach a diagnostic", () => {
  const leaky = Object.assign(new Error(`connect failed ${FAKE_DB_URL} token=${FAKE_TOKEN} key=${FAKE_KEY}`), { code: `bad code ${FAKE_KEY}`, status: "not-a-status" });
  for (const diagnostic of [geminiEmbeddingDiagnostic(leaky), astraConnectionDiagnostic(leaky), neonDiagnostic(leaky, true)]) {
    const text = JSON.stringify(diagnostic);
    assert.doesNotMatch(text, /fake-password|ep-secret-host|fake-test-token|AIzaFake|connect failed/);
    assert.equal(diagnostic.httpStatus, undefined);
  }
  const weirdName = Object.assign(new Error("x"), { name: `Error ${FAKE_KEY}` });
  assert.equal(geminiEmbeddingDiagnostic(weirdName).errorName, undefined);
  assert.equal(astraDataApiErrorCode({ errors: [{ errorCode: "COLLECTION_NOT_EXIST", message: `secret ${FAKE_TOKEN}` }] }), "COLLECTION_NOT_EXIST");
  assert.equal(astraDataApiErrorCode({ errors: [{ errorCode: `bad ${FAKE_TOKEN}` }] }), "UNKNOWN_DATA_API_ERROR");
  assert.deepEqual(retrievalConfigPresence({ DATABASE_URL: FAKE_DB_URL }).DATABASE_URL, "SET");
});

test("Gemini embedding errors are classified by HTTP status and network code", () => {
  assert.deepEqual(geminiEmbeddingDiagnostic(Object.assign(new Error("x"), { name: "ApiError", status: 403 })),
    { source: "astra", stage: "gemini_embedding", category: "authentication", errorName: "ApiError", httpStatus: 403 });
  assert.equal(geminiEmbeddingDiagnostic(Object.assign(new Error("x"), { status: 429 })).category, "quota_or_rate_limit");
  const dns = Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  assert.equal(geminiEmbeddingDiagnostic(dns).category, "network_dns");
  assert.equal(geminiEmbeddingDiagnostic(dns).errorCode, "ENOTFOUND");
});

test("Astra HTTP status, Data API errors and connection failures are distinguished", async () => {
  assert.equal(astraHttpDiagnostic(401).category, "authentication");
  assert.equal(astraHttpDiagnostic(404).category, "endpoint_or_keyspace_not_found");
  const saved = { ...process.env };
  // Configuration missing → astra_configuration, before any network call.
  delete process.env.ASTRA_DB_API_ENDPOINT; delete process.env.ASTRA_DB_APPLICATION_TOKEN;
  try {
    await assert.rejects(retrieveAstraChunks("q", async () => { throw new Error("must not fetch"); }),
      (error) => error instanceof AstraRagError && error.diagnostic.stage === "astra_configuration");
    // Missing Gemini key → gemini_embedding/not_configured.
    process.env.ASTRA_DB_API_ENDPOINT = "https://db-test.apps.astra.datastax.com";
    process.env.ASTRA_DB_APPLICATION_TOKEN = FAKE_TOKEN;
    delete process.env.GEMINI_API_KEY;
    await assert.rejects(retrieveAstraChunks("q", async () => { throw new Error("must not fetch"); }), (error) => {
      assert.deepEqual(error.diagnostic, { source: "astra", stage: "gemini_embedding", category: "not_configured" });
      assert.doesNotMatch(JSON.stringify(error.diagnostic), /db-test|fake-test-token/);
      return true;
    });
  } finally {
    for (const key of ["ASTRA_DB_API_ENDPOINT", "ASTRA_DB_APPLICATION_TOKEN", "GEMINI_API_KEY"]) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});

test("Neon configuration, connection, authentication and SQL schema errors are distinguished", () => {
  assert.equal(neonDiagnostic(new Error("Document library is not configured."), false).stage, "neon_configuration");
  assert.equal(neonDiagnostic(Object.assign(new Error("x"), { name: "NeonDbError", code: "28P01" }), true).stage, "neon_authentication");
  const schema = neonDiagnostic(Object.assign(new Error(`relation does not exist ${FAKE_DB_URL}`), { name: "NeonDbError", code: "42P01" }), true);
  assert.deepEqual(schema, { source: "neon", stage: "neon_schema", category: "schema_missing_or_mismatched", errorName: "NeonDbError", errorCode: "42P01" });
  assert.equal(neonDiagnostic(Object.assign(new Error("x"), { code: "42703" }), true).stage, "neon_schema");
  assert.equal(neonDiagnostic(Object.assign(new Error("x"), { code: "22P02" }), true).stage, "neon_query");
  const connection = neonDiagnostic(Object.assign(new Error("Error connecting to database: fetch failed"), { cause: { code: "ETIMEDOUT" } }), true);
  assert.equal(connection.stage, "neon_connection");
  assert.equal(connection.errorCode, "ETIMEDOUT");
  assert.equal(neonDiagnostic(new Error("Database connection string format for `neon()` should be: postgresql://..."), true).category, "invalid_connection_string");
});
