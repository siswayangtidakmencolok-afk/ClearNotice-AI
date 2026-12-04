/**
 * Browser end-to-end check for Phase 3.2 Step 2A (separate from the API-level suite in tests/*.test.mjs).
 *
 *   node tests/e2e/ecosentra-v2.e2e.mjs <baseUrl> [--live] [--out <dir>]
 *
 * Drives headless Chrome (DevTools protocol; no extra dependency) through the full user flow:
 * Upload → Extract → Run analysis → Analysis Brief → Evidence Ledger → Source Document.
 *
 * Replay mode (default): the browser's /api/analyze/part requests are answered from the recorded model
 * answers in tests/fixtures/ecosentra-v2/recorded/run1.json, so no provider is called for the parts.
 * Start the server for replay so that the merge step's summary call cannot reach a provider either, e.g.
 *   AI_PROVIDER_ORDER=ariaseta ARIASETA_BASE_URL=http://127.0.0.1:9 npx next start -p 3108
 * Live mode (--live): nothing is intercepted; real providers analyse the document.
 *
 * Exit code 0 when every check passes. Prints measured numbers; writes screenshots to --out if given.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://localhost:3108";
const LIVE = process.argv.includes("--live");
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : undefined;
const FIXTURE = fileURLToPath(new URL("../fixtures/ecosentra-v2.docx", import.meta.url));
const RECORDED = JSON.parse(readFileSync(new URL("../fixtures/ecosentra-v2/recorded/run1.json", import.meta.url), "utf8"));
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9350 + Math.floor(Math.random() * 40);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "cn-e2e-"))}`, "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
let targets;
for (let i = 0; i < 60 && !targets; i += 1) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(250); } }
const ws = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve));
let nextId = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); } else listeners.forEach((listener) => listener(message));
});
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (reply.result?.exceptionDetails) throw new Error(`page error: ${reply.result.exceptionDetails.text} ${reply.result.exceptionDetails.exception?.description ?? ""}`);
  return reply.result.result.value;
};
const waitFor = async (expression, timeoutMs, label) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await evaluate(expression)) return true; await sleep(400); }
  throw new Error(`timed out waiting for ${label}`);
};
const pageErrors = [];
listeners.push((message) => {
  if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails.text);
  if (message.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
});
const shot = async (name) => {
  if (!OUT) return;
  const shotData = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(shotData.result.data, "base64"));
};
await send("Page.enable");
await send("Runtime.enable");
await send("DOM.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
const go = async (path) => { await send("Page.navigate", { url: `${BASE}${path}` }); await sleep(2500); };
const STORAGE_KEY = "clearnotice_investigation_state_v2";
const saved = () => evaluate(`JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null")`);

try {
  // ------------------------------------------------------------------ Upload → Extract
  await go("/");
  await evaluate("localStorage.clear(); sessionStorage.clear(); true");
  await go("/");
  await evaluate(`[...document.querySelectorAll('button')].find((b) => /New Notice/.test(b.innerText))?.click(); true`);
  await sleep(800);
  const doc = await send("DOM.getDocument");
  const input = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: "input[type=file]" });
  await send("DOM.setFileInputFiles", { nodeId: input.result.nodeId, files: [FIXTURE] });
  await waitFor(`(document.querySelector('textarea')?.value ?? '').includes('Batas pengumpulan proposal teknis')`, 30_000, "extracted text");
  const text = await evaluate("document.querySelector('textarea').value");
  const units = text.split(/\n\s*\n/).filter((item) => item.trim());
  check("extract: 199 units, table rows kept whole", units.length === 199, `${units.length} units, ${text.length} chars`);
  check("extract: 20 Juni row is one labelled unit", units.includes("[Tabel 5. Jadwal Kegiatan EAC 2027] No: 4 | Kegiatan: Batas pengumpulan proposal teknis | Tanggal: Minggu, 20 Juni 2027 | Waktu (WITA): 23.59"));

  // ------------------------------------------------------------------ Run analysis (replay or live)
  let partRequests = 0;
  if (!LIVE) {
    const answers = RECORDED.attempts.filter((attempt) => attempt.analysis);
    await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/analyze/part*" }] });
    listeners.push((message) => {
      if (message.method !== "Fetch.requestPaused") return;
      const body = JSON.parse(message.params.request.postData ?? "{}");
      // Recorded answer i for part i (the recording has as many answers as the current plan has parts).
      const answer = answers[(body.index - 1) % answers.length];
      partRequests += 1;
      const payload = { index: body.index, provider: answer.provider, modelId: answer.modelId, durationMs: 1, analysis: answer.analysis };
      send("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify(payload)).toString("base64") });
    });
  }
  const started = Date.now();
  await evaluate(`[...document.querySelectorAll('button')].find((b) => /Run analysis/.test(b.innerText)).click(); true`);
  await waitFor(`(() => { const s = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null"); return Boolean(s && s.analysis && s.analysis.evidence && s.analysis.evidence.length && s.analysis.coverage); })()`, LIVE ? 180_000 : 60_000, "analysis result");
  const seconds = Math.round((Date.now() - started) / 1000);
  const state = await saved();
  const a = state.analysis;
  const lists = ["keyFacts", "importantDates", "eligibility", "requirements", "teamRequirements", "submissionSteps", "costsAndFees", "actionItems", "warnings", "benefits", "nextSteps"];
  const cited = lists.flatMap((list) => (a[list] ?? []).filter((item) => item.evidenceId).map((item) => ({ ...item, list })));
  const anchorOf = (item) => a.evidence.find((entry) => entry.id === item.evidenceId);
  console.log(`\nRESULT (${LIVE ? "live" : "replay"}, ${seconds} s): ${JSON.stringify({
    status: a.quality.status, verified: a.quality.verifiedFindings, partiallySupported: a.quality.partiallySupported, unsupported: a.quality.unsupported,
    omitted: a.quality.omittedFindings, citations: a.evidence.length, conflicts: (a.conflicts ?? []).length, parts: a.coverage.parts, failedParts: a.coverage.failedParts.length,
    providers: a.coverage.providers, location: `${a.overview.location.status}: ${a.overview.location.detail}`, partRequestsIntercepted: partRequests,
  })}\n`);
  if (OUT) writeFileSync(join(OUT, "result.json"), JSON.stringify(a, null, 2));
  if (!LIVE) check("replay: every part request answered from the recording", partRequests === a.coverage.parts, `${partRequests} intercepted, ${a.coverage.parts} parts`);
  const june20 = a.importantDates.find((date) => /20 Juni 2027/.test(`${date.label} ${date.detail}`));
  const june22 = a.importantDates.find((date) => /22 Juni 2027/.test(`${date.label} ${date.detail}`));
  check("result: 20 Juni deadline is a verified finding citing its schedule row", june20 && june20.support === "verified" && /Kegiatan: Batas pengumpulan proposal teknis/.test(anchorOf(june20)?.quote ?? ""), june20 ? `${june20.label} → ${anchorOf(june20)?.id} cells ${JSON.stringify(anchorOf(june20)?.cells)}` : "missing");
  check("result: 22 Juni (TG-1) is a verified finding", june22 && june22.support === "verified", june22 ? `${june22.label} [${june22.support}${june22.supportIssues?.length ? `: ${june22.supportIssues.join("; ")}` : ""}] → ${anchorOf(june22)?.quote ?? "no citation"}` : "missing");
  const prize = cited.find((item) => /Rp ?15\.000\.000/.test(item.detail) && /Juara 2/i.test(`${item.label} ${item.detail} ${anchorOf(item)?.quote}`));
  check("result: a prize amount cites its prize-table row", Boolean(prize) && /Penghargaan: Juara 2/.test(anchorOf(prize)?.quote ?? ""), prize ? `${prize.label}: ${prize.detail.slice(0, 60)}` : "no Juara 2 / Rp15.000.000 finding");
  check("result: no citation is a bare fragment (< 20 chars)", a.evidence.every((entry) => entry.quote.length >= 20));

  // ------------------------------------------------------------------ Analysis Brief
  await go("/analysis-brief");
  await shot("e2e-brief");
  const briefText = await evaluate("document.body.innerText");
  check("brief: shows the 20 Juni deadline", /20 Juni 2027/.test(briefText));
  check("brief: shows the 22 Juni deadline", /22 Juni 2027/.test(briefText));
  // Click the citation of the 20 Juni date (rendered as "[E..] ¶n").
  const citeId = anchorOf(june20)?.id;
  const clicked = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => x.innerText.trim().startsWith('[${citeId}]')); if (!b) return false; b.click(); return true; })()`);
  check("brief: the 20 Juni citation button exists", clicked, citeId);
  await sleep(2500);

  // ------------------------------------------------------------------ Source Document (jump from the brief)
  const sourceCheck = async (label) => {
    const info = await evaluate(`(() => {
      const target = document.getElementById('doc-cite-${citeId}');
      const cell = target?.closest('[data-cell]');
      const row = cell?.parentElement;
      const active = [...document.querySelectorAll('[data-cell][data-evidence-active="true"]')].map((c) => Number(c.dataset.cell));
      const rect = target?.getBoundingClientRect();
      return { path: location.pathname, cell: cell ? Number(cell.dataset.cell) : null, cellText: cell?.innerText.replace(/\\s+/g, ' '), rowText: row?.innerText.replace(/\\s+/g, ' ').slice(0, 200), active,
        inView: rect ? rect.top >= 0 && rect.bottom <= innerHeight : false, stale: /do not match the document text/.test(document.body.innerText) };
    })()`);
    const expectedCells = anchorOf(june20)?.cells ?? [];
    check(`${label}: lands on the Source Document`, info.path === "/source-document", info.path);
    check(`${label}: the jump target is inside the cited row's cell`, info.cell !== null && expectedCells.includes(info.cell) && /Batas pengumpulan proposal teknis/.test(info.rowText ?? ""), `cell ${info.cell}: ${info.cellText}`);
    check(`${label}: exactly the cited cells are highlighted`, JSON.stringify(info.active) === JSON.stringify(expectedCells), `active ${JSON.stringify(info.active)} vs cited ${JSON.stringify(expectedCells)}`);
    check(`${label}: the cited cell is scrolled into view`, info.inView);
    check(`${label}: no stale-citation notice for a fresh analysis`, !info.stale);
    return info;
  };
  await sleep(1200);
  await sourceCheck("brief → source");
  await shot("e2e-source-row");

  // ------------------------------------------------------------------ Evidence Ledger → Source Document
  await go("/evidence-ledger");
  await shot("e2e-ledger");
  const ledgerText = await evaluate("document.body.innerText");
  const ledgerRef = `E-${String(a.evidence.findIndex((entry) => entry.id === citeId) + 1).padStart(3, "0")}`;
  check("ledger: lists the 20 Juni row citation", ledgerText.includes(ledgerRef) && /Batas pengumpulan proposal teknis/.test(ledgerText), ledgerRef);
  const ledgerClicked = await evaluate(`(() => {
    // The "Jump to Passage" button whose nearest ancestor showing a ledger reference shows this one.
    const button = [...document.querySelectorAll('button')].filter((b) => /Jump to Passage/i.test(b.innerText)).find((b) => {
      let node = b.parentElement;
      while (node && !/E-\\d{3}/.test(node.innerText)) node = node.parentElement;
      return node && (node.innerText.match(/E-\\d{3}/g) ?? []).includes(${JSON.stringify(ledgerRef)}) && (node.innerText.match(/E-\\d{3}/g) ?? []).length <= 2;
    });
    if (!button) return false; button.click(); return true;
  })()`);
  if (ledgerClicked) { await sleep(2500); await sourceCheck("ledger → source"); }
  else check("ledger: jump-to-source control found for the row", false, "control not found");

  // ------------------------------------------------------------------ Old saved analyses
  // (a) An analysis saved before Step 2A, with the text it was made from (old extraction, one cell per
  //     paragraph): its own numbering still matches, so citations are shown and no notice appears.
  const oldPath = process.env.OLD_ANALYSIS_DIR;
  if (oldPath) {
    const oldExtract = JSON.parse(readFileSync(join(oldPath, "extract.json"), "utf8"));
    const oldResult = JSON.parse(readFileSync(join(oldPath, "result.json"), "utf8"));
    await evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify({ source: oldExtract.source, paragraphPages: oldExtract.paragraphPages, uploadedFile: null, isDemo: false, analysis: oldResult.analysis, isEditing: false }))}); true`);
    await go("/source-document");
    const old = await evaluate(`({ marks: document.querySelectorAll('mark[id^="doc-cite-"]').length, stale: /do not match the document text/.test(document.body.innerText) })`);
    check("old saved analysis with its own text: citations still highlighted, no notice", old.marks > 0 && !old.stale, `${old.marks} marks`);
    // (b) The same old analysis against the new extraction's text: numbering no longer matches.
    await evaluate(`localStorage.setItem(${JSON.stringify(STORAGE_KEY)}, ${JSON.stringify(JSON.stringify({ source: text, paragraphPages: units.map(() => null), uploadedFile: null, isDemo: false, analysis: oldResult.analysis, isEditing: false }))}); true`);
    await go("/source-document");
    const mismatched = await evaluate(`({ notice: [...document.querySelectorAll('[role=status]')].map((n) => n.innerText).find((t) => /do not match/.test(t)) ?? null })`);
    check("old analysis against renumbered text: re-run notice instead of wrong highlights", Boolean(mismatched.notice), mismatched.notice ?? "no notice");
    await shot("e2e-stale-notice");
  } else {
    console.log("SKIP  old saved analyses (set OLD_ANALYSIS_DIR to a folder with extract.json and result.json from before Step 2A)");
  }
  check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (error) {
  check("flow completed", false, error instanceof Error ? error.message : String(error));
} finally {
  ws.close();
  chrome.kill();
}
const failed = results.filter((result) => !result.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
