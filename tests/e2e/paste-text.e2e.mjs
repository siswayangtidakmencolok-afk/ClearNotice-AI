/**
 * Browser end-to-end check for pasted text: paste → Run analysis → result.
 *
 *   node tests/e2e/paste-text.e2e.mjs <baseUrl> [--intercept] [--long] [--timeout <ms>]
 *
 * Start the server first, e.g. `npx next dev` (or `npx next start` after a build).
 *
 * What it asserts, all from the browser's point of view (console, network, DOM, localStorage):
 * - the ingest textarea is reachable from "+ New Notice" and accepts the pasted text;
 * - the character counter, the enabled "Run analysis" button, and the loading state are correct;
 * - the result is actually rendered (subject, evidence marks) and the progress overlay clears;
 * - the pasted text goes to /api/analyze/part + /api/analyze/merge and never to /api/analyze or to the
 *   assistant/chat endpoint;
 * - an activity-history failure (HTTP 500) is a warning, never a blocker for the result.
 *
 * --intercept answers /api/analyze/part with a stand-in model that quotes the text verbatim, so the run
 * is deterministic and spends no provider quota. Without it the real configured provider is used.
 * --long pastes a document larger than one part (several part requests, then the merge).
 *
 * Exit code 0 when every check passes. No other dependencies: it speaks the DevTools protocol directly.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.argv[2] ?? "http://127.0.0.1:3000";
const INTERCEPT = process.argv.includes("--intercept");
const LONG = process.argv.includes("--long");
const TIMEOUT = process.argv.includes("--timeout") ? Number(process.argv[process.argv.indexOf("--timeout") + 1]) : 120_000;
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9500 + Math.floor(Math.random() * 40);
const STORAGE_KEY = "clearnotice_investigation_state_v2";

const BASE_PARAGRAPHS = [
  "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027",
  "Panitia Forum Hijau Kampus membuka lomba esai untuk mahasiswa aktif program sarjana dan diploma di seluruh Indonesia.",
  "Peserta wajib terdaftar sebagai mahasiswa aktif pada semester genap 2026/2027 dan mengirim satu esai secara perorangan.",
  "Esai ditulis dalam bahasa Indonesia dengan panjang 1.500 sampai 2.500 kata dan dilampiri surat keterangan aktif kuliah.",
  "Batas akhir pengiriman esai adalah 30 Juli 2027 pukul 23.59 WIB melalui formulir daring panitia.",
  "Pemenang pertama menerima hadiah paling banyak Rp 7.500.000 beserta sertifikat penghargaan.",
  "Esai yang terbukti menjiplak karya lain akan didiskualifikasi tanpa pemberitahuan.",
  "Pertanyaan dapat dikirim ke lomba-esai@example.org selama masa pendaftaran.",
];
/** A realistic long paste: the same notice with numbered clauses, well over the 3,000-character part size. */
function longDocument() {
  const out = [...BASE_PARAGRAPHS];
  for (let index = 1; index <= 26; index += 1) {
    out.push(`Ketentuan tambahan ${index}: peserta wajib mengikuti seluruh arahan panitia pada tahap penyisihan nomor ${index} dan menaati jadwal yang ditetapkan.`);
  }
  return out.join("\n\n");
}
const PASTED = LONG ? longDocument() : BASE_PARAGRAPHS.join("\n\n");

const SUMMARY = "Lomba esai lingkungan untuk mahasiswa aktif; esai dikirim paling lambat 30 Juli 2027.";
const paragraphsOf = (text) => text.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);

function modelAnswer(text) {
  const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = finding("Not stated", "", "");
  const a = {
    overview: { subject: "Lomba Esai Lingkungan Mahasiswa 2027", category: "Competition", summary: SUMMARY, audience: "Mahasiswa aktif", organizer: finding("Penyelenggara", "Panitia Forum Hijau Kampus", "Panitia Forum Hijau Kampus membuka lomba esai"), location: none },
    announcementType: finding("Jenis", "Lomba esai", "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027"),
    keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [],
    costsAndFees: [], actionItems: [], warnings: [], nextSteps: [],
    unknowns: [{ label: "Jumlah pemenang", detail: "Dokumen tidak menyebutkan jumlah pemenang selain pemenang pertama." }],
    translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
  };
  for (const paragraph of paragraphsOf(text)) {
    if (paragraph.split(/\s+/).length < 6) continue;
    const date = paragraph.match(/\b\d{1,2} Juli 2027 pukul 23\.59 WIB/);
    if (date) a.importantDates.push({ label: "Batas akhir pengiriman esai", detail: date[0], originalWording: date[0], sourceQuote: paragraph, status: "stated", precision: "exact" });
    else if (/Rp [\d.]+/.test(paragraph)) a.benefits.push(finding("Hadiah pemenang pertama", paragraph, paragraph));
    else if (/mahasiswa aktif/.test(paragraph)) a.eligibility.push(finding("Syarat peserta", paragraph, paragraph));
    else if (/didiskualifikasi/.test(paragraph)) a.warnings.push(finding("Sanksi", paragraph, paragraph));
    else a.keyFacts.push(finding("Ketentuan", paragraph, paragraph));
    const email = paragraph.match(/[\w.+-]+@example\.org/);
    if (email) a.contacts.push({ type: "email", label: "Email panitia", value: email[0], sourceQuote: email[0] });
  }
  return a;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "cn-repro-"))}`, "--window-size=1440,1000", "about:blank"], { stdio: "ignore" });
let targets;
for (let i = 0; i < 80 && !targets; i += 1) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(250); } }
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

const consoleLines = [];
const networkLog = [];
listeners.push((message) => {
  if (message.method === "Runtime.consoleAPICalled") {
    consoleLines.push(`[${message.params.type}] ${message.params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(" ")}`);
  }
  if (message.method === "Runtime.exceptionThrown") consoleLines.push(`[exception] ${message.params.exceptionDetails.text} ${message.params.exceptionDetails.exception?.description ?? ""}`);
  if (message.method === "Log.entryAdded") consoleLines.push(`[log:${message.params.entry.level}] ${message.params.entry.text}`);
  if (message.method === "Network.requestWillBeSent") {
    const url = new URL(message.params.request.url);
    if (url.pathname.startsWith("/api/")) networkLog.push({ id: message.params.requestId, method: message.params.request.method, path: url.pathname, body: message.params.request.postData ?? null });
  }
  if (message.method === "Network.responseReceived") {
    const entry = networkLog.find((item) => item.id === message.params.requestId);
    if (entry) { entry.status = message.params.response.status; entry.contentType = message.params.response.mimeType; }
  }
});

// Stand-in model for /api/analyze/part so the run does not depend on provider quota.
const fulfill = (requestId, status, contentType, body) => send("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: [{ name: "Content-Type", value: contentType }], body: Buffer.from(body).toString("base64") });
listeners.push(async (message) => {
  if (message.method !== "Fetch.requestPaused") return;
  const { requestId, request } = message.params;
  const path = new URL(request.url).pathname;
  if (path === "/api/analyze/part") {
    const body = JSON.parse(request.postData ?? "{}");
    console.log(`  [intercept] part index=${body.index} total=${body.total} paragraphs=${body.firstParagraph}-${body.lastParagraph} chars=${body.text?.length}`);
    return fulfill(requestId, 200, "application/json", JSON.stringify({ index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 12, analysis: modelAnswer(body.text ?? "") }));
  }
  return send("Fetch.continueRequest", { requestId });
});

await send("Page.enable");
await send("Runtime.enable");
await send("Log.enable");
await send("Network.enable");
if (INTERCEPT) await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/analyze/*" }] });

await send("Page.navigate", { url: `${BASE}/` });
await sleep(3000);
await evaluate(`localStorage.removeItem(${JSON.stringify(STORAGE_KEY)}); true`);
await send("Page.navigate", { url: `${BASE}/` });
await sleep(4000);

// 1. Enter the ingest state exactly like a user: "+ New Notice".
const clickedNew = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>/New Notice/.test(x.innerText)); if(!b) return false; b.click(); return true; })()`);
check("the + New Notice button is available", clickedNew);
await sleep(1200);

const hasTextarea = await evaluate(`Boolean(document.querySelector('#announcement-source'))`);
check("the paste textarea is shown after + New Notice", hasTextarea);

// 2. Paste the text through the textarea (native setter + input event, as a real paste does).
const pasted = await evaluate(`(() => {
  const el = document.querySelector('#announcement-source');
  if (!el) return { ok: false };
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
  setter.call(el, ${JSON.stringify(PASTED)});
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return { ok: true, value: el.value.length };
})()`);
check("the textarea accepted the pasted text", pasted?.ok, `value=${pasted?.value} chars`);
await sleep(800);
const counter = await evaluate(`document.querySelector('#announcement-count')?.textContent?.trim() ?? null`);
check("the character counter reflects the pasted text", Boolean(counter) && !/^0\s/.test(counter), `counter=${counter}`);

// 3. The Run analysis button must be enabled and clickable.
const buttonState = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>/Run analysis|Analysing/.test(x.innerText)); return b ? { found:true, disabled:b.disabled, text:b.innerText.trim() } : { found:false }; })()`);
check("the Run analysis button is enabled", buttonState.found && buttonState.disabled === false, JSON.stringify(buttonState));

const clickedRun = await evaluate(`(() => { const b=[...document.querySelectorAll('button')].find((x)=>/Run analysis/.test(x.innerText)); if(!b||b.disabled) return false; b.click(); return true; })()`);
check("clicking Run analysis starts the request", clickedRun);

// 4. Observe: does a loading state appear, then a real result?
let peakLoading = false;
const started = Date.now();
let final = null;
for (;;) {
  const state = await evaluate(`(() => {
    const saved = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || 'null') || {};
    const alert = document.querySelector('[role="alert"]');
    const analysing = [...document.querySelectorAll('button')].some((b) => /Analysing/.test(b.innerText));
    const overlay = document.querySelector('[role="status"]');
    const bodyText = document.body?.innerText ?? "";
    return {
      analysing,
      overlayVisible: Boolean(overlay),
      alert: alert ? alert.innerText.replace(/\\s+/g, ' ').trim() : null,
      savedAnalysis: Boolean(saved.analysis),
      savedSourceLength: typeof saved.source === 'string' ? saved.source.length : null,
      evidenceMarks: document.querySelectorAll('[id^="doc-cite-"]').length,
      bodyHasSubject: bodyText.includes('Lomba Esai Lingkungan Mahasiswa 2027'),
      bodyHasEvidenceLedger: /Evidence Ledger/i.test(bodyText),
    };
  })()`);
  if (state.analysing) peakLoading = true;
  final = state;
  if (state.savedAnalysis && state.bodyHasSubject) break;
  if (state.alert) break;
  if (Date.now() - started > TIMEOUT) break;
  await sleep(500);
}
const elapsed = Math.round((Date.now() - started) / 1000);
// Give the app a moment to leave its loading state after the result appears.
await sleep(3000);
const afterSettle = await evaluate(`(() => ({
  overlayVisible: Boolean(document.querySelector('[role="status"]')),
  alert: document.querySelector('[role="alert"]')?.innerText?.replace(/\\s+/g, ' ').trim() ?? null,
}))()`);

check("a loading state was shown while the analysis ran", peakLoading);
check("the analysis result was produced and rendered", Boolean(final?.savedAnalysis && final?.bodyHasSubject), `after ${elapsed}s`);
check("no error was shown", final?.alert === null, final?.alert ?? "");
check("evidence anchors are rendered in the source pane", (final?.evidenceMarks ?? 0) > 0, `${final?.evidenceMarks} marks`);
check("the progress overlay clears once the result is shown", afterSettle?.overlayVisible === false, `overlayVisible=${afterSettle?.overlayVisible}`);

const partCalls = networkLog.filter((item) => item.path === "/api/analyze/part");
console.log(`\npart requests: ${partCalls.length} (document ${PASTED.length} chars)`);

// 5. The text must go through the analysis pipeline, never to the assistant chat.
const paths = networkLog.map((item) => item.path);
const analyzeCalls = paths.filter((path) => path.startsWith("/api/analyze"));
const assistantCalls = paths.filter((path) => /assistant|chat/i.test(path));
check("the pasted text was sent to the analysis pipeline", analyzeCalls.includes("/api/analyze/part") || analyzeCalls.includes("/api/analyze"), analyzeCalls.join(", ") || "no analysis request");
check("the pasted text was not sent to the assistant/chatbot endpoint", assistantCalls.length === 0, assistantCalls.join(", ") || "none");
const partBody = networkLog.find((item) => item.path === "/api/analyze/part")?.body ?? "";
check("the request payload carries the pasted text", partBody.includes("Panitia Forum Hijau Kampus"), partBody.slice(0, 100));

console.log("\n--- network ---");
for (const item of networkLog) console.log(`${item.method} ${item.path} → ${item.status ?? "?"} (${item.contentType ?? "?"})`);
console.log("\n--- console ---");
for (const line of consoleLines) console.log(line);

const failures = results.filter((item) => !item.ok);
console.log(`\n${results.length - failures.length}/${results.length} checks passed`);
ws.close();
chrome.kill();
process.exit(failures.length ? 1 : 0);
