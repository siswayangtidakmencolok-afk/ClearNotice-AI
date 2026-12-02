// Regression cases from reviewed feedback and live-test findings (tests/eval/cases/*.json).
// Each case runs through the real chat pipeline with mocked retrieval and providers; see tests/eval/README.md.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { runChatPipeline } from "../lib/ai/chat-pipeline.ts";
import { createDeadline } from "../lib/ai/request-deadline.ts";

const dir = new URL("./eval/cases/", import.meta.url);
const cases = readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(new URL(name, dir), "utf8")));

const chunk = (item, prefix) => ({ documentId: item.id, documentName: item.name, chunkId: item.id.startsWith(prefix) ? item.id : `${prefix}${item.id}`, text: item.text, pageNumber: null, sourceText: item.text, retrievalScore: 0.8 });

test("eval dataset is not empty and every case is well formed", () => {
  assert.ok(cases.length >= 10);
  for (const c of cases) {
    assert.ok(c.id && c.description && c.input?.message && c.expect && c.source, `case ${c.id ?? "?"} is incomplete`);
    assert.equal(JSON.stringify(c.expect).includes("TODO"), false, `case ${c.id} still has TODO expectations`);
  }
});

for (const c of cases) {
  test(`eval: ${c.id}`, async () => {
    const seen = { astraQueries: [], neonQueries: [], general: [], grounded: 0 };
    const deps = {
      retrieveAstra: async (query) => { seen.astraQueries.push(query); return { chunks: (c.input.astra ?? []).map((item) => chunk(item, "astra:")), status: "available" }; },
      retrieveNeon: async (query) => { seen.neonQueries.push(query); return { chunks: (c.input.neon ?? []).map((item) => chunk(item, "doc:")), status: "available" }; },
      libraryStatus: async () => c.input.library ?? { documents: 0, indexed: 0 },
      rerank: async (_q, chunks) => ({ items: chunks, status: "reranked" }),
      answerFromDocuments: async (_q, chunks) => { seen.grounded += 1; return { answer: "grounded", citations: [{ chunkId: chunks[0].chunkId, quote: chunks[0].text }], insufficientEvidence: false, provider: "gemini", modelId: "m" }; },
      generalChat: async (input) => { seen.general.push(input); return { answer: c.mockAnswer ?? "Jawaban.", provider: "gemini", modelId: "m", durationMs: 1, fallbackUsed: false }; },
    };
    const result = await runChatPipeline({
      message: c.input.message, history: c.input.history ?? [], requireDocuments: c.input.requireDocuments ?? false,
      sessionId: "0f0e0d0c-0b0a-4998-8776-655443322110", conversationId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
      deadline: createDeadline(), investigation: c.input.investigation ?? undefined,
    }, deps);
    const e = c.expect;
    const system = seen.general[0]?.systemInstruction ?? "";
    const query = seen.neonQueries[0] ?? "";
    if (e.mode) assert.equal(result.mode, e.mode, "mode");
    if (e.intent) assert.ok(e.intent.split("|").includes(result.intent), `intent ${result.intent} not in ${e.intent}`);
    if (e.noEvidenceReason) assert.equal(result.noEvidenceReason, e.noEvidenceReason);
    if (e.providerCalled !== undefined) assert.equal(seen.general.length + seen.grounded > 0, e.providerCalled, "providerCalled");
    if (e.groundedCalled !== undefined) assert.equal(seen.grounded > 0, e.groundedCalled, "groundedCalled");
    if (e.astraCalled !== undefined) assert.equal(seen.astraQueries.length > 0, e.astraCalled, "astraCalled");
    if (e.followUp !== undefined) assert.equal(result.context.followUp, e.followUp, "followUp");
    if (e.usedInvestigation !== undefined) assert.equal(result.context.usedInvestigation, e.usedInvestigation, "usedInvestigation");
    if (e.historyTurnsSent !== undefined) assert.equal(seen.general[0]?.history.length ?? 0, e.historyTurnsSent, "history turns sent");
    for (const text of e.retrievalQueryIncludes ?? []) assert.ok(query.includes(text), `retrieval query lacks "${text}": ${query}`);
    for (const text of e.systemIncludes ?? []) assert.ok(system.includes(text), `system instruction lacks "${text}"`);
    for (const text of e.systemExcludes ?? []) assert.ok(!system.includes(text), `system instruction must not contain "${text}"`);
  });
}
