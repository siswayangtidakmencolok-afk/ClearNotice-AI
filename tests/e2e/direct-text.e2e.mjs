/**
 * Browser end-to-end check for pasted text (the HTTP 504 fix), on a desktop and a mobile viewport.
 *
 *   node tests/e2e/direct-text.e2e.mjs <baseUrl> [--out <dir>]
 *
 * Start the server so that no AI provider can be reached (Ariaseta needs an https base URL, so this
 * leaves no document provider configured; the merge step of a one-part text makes no AI call anyway):
 *   AI_PROVIDER_ORDER=ariaseta DOCUMENT_PROVIDER_ORDER=ariaseta ARIASETA_BASE_URL=http://127.0.0.1:9 npx next start -p 3108
 *
 * Drives headless Chrome over the DevTools protocol (no extra dependency). The browser's
 * /api/analyze/part requests are answered by a stand-in model that quotes the text verbatim; selected
 * part or merge requests get the HTML 504 page a hosting platform returns when it stops a function;
 * every other merge request reaches the real server (evidence mapping, Step 2A checks). Any request to
 * /api/analyze (the old single-request path) fails the run.
 *
 * Exit code 0 when every check passes. Writes screenshots to --out if given.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = process.argv[2] ?? "http://localhost:3108";
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : undefined;
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9400 + Math.floor(Math.random() * 40);
const STORAGE_KEY = "clearnotice_investigation_state_v2";

const PASTED = [
  "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027",
  "Panitia Forum Hijau Kampus membuka lomba esai untuk mahasiswa aktif program sarjana dan diploma di seluruh Indonesia.",
  "Peserta wajib terdaftar sebagai mahasiswa aktif pada semester genap 2026/2027 dan mengirim satu esai secara perorangan.",
  "Esai ditulis dalam bahasa Indonesia dengan panjang 1.500 sampai 2.500 kata dan dilampiri surat keterangan aktif kuliah.",
  "Batas akhir pengiriman esai adalah 30 Juli 2027 pukul 23.59 WIB melalui formulir daring panitia.",
  "Pemenang pertama menerima hadiah paling banyak Rp 7.500.000 beserta sertifikat penghargaan.",
  "Esai yang terbukti menjiplak karya lain akan didiskualifikasi tanpa pemberitahuan.",
  "Pertanyaan dapat dikirim ke lomba-esai@example.org selama masa pendaftaran.",
].join("\n\n");
const SUMMARY = "Lomba esai lingkungan untuk mahasiswa aktif; esai dikirim paling lambat 30 Juli 2027.";
const paragraphsOf = (text) => text.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean);
const norm = (text) => text.replace(/\s+/g, " ").trim();

/** Stand-in model: findings quoted verbatim from the text it is given. */
function modelAnswer(text) {
  const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = finding("Not stated", "", "");
  const organizer = "Panitia Forum Hijau Kampus membuka lomba esai";
  const title = "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027";
  const a = {
    overview: { subject: "Lomba Esai Lingkungan Mahasiswa 2027", category: "Competition", summary: SUMMARY, audience: "Mahasiswa aktif", organizer: text.includes(organizer) ? finding("Penyelenggara", "Panitia Forum Hijau Kampus", organizer) : none, location: none },
    announcementType: text.includes(title) ? finding("Jenis", "Lomba esai", title) : none,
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
  if (text.includes("dilampiri surat keterangan aktif kuliah")) a.nextSteps.push({ detail: "Siapkan surat keterangan aktif kuliah sebelum mengirim esai.", sourceQuote: "dilampiri surat keterangan aktif kuliah" });
  return a;
}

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
const pageErrors = [];
listeners.push((message) => {
  if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails.text);
  if (message.method === "Page.javascriptDialogOpening") send("Page.handleJavaScriptDialog", { accept: true });
});
const shot = async (name) => {
  if (!OUT) return;
  const data = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data.result.data, "base64"));
};
const go = async (path) => { await send("Page.navigate", { url: `${BASE}${path}` }); await sleep(2500); };

// ------------------------------------------------------------------ Request interception
const traffic = { parts: [], merges: [], single: 0 };
const plan = { part: () => "ok", merge: () => "continue", delayMs: 0 };
const fulfill = (requestId, status, contentType, body) => send("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: [{ name: "Content-Type", value: contentType }], body: Buffer.from(body).toString("base64") });
const GATEWAY_PAGE = "<!DOCTYPE html><html><body><h1>504 Gateway Timeout</h1><p>The function did not respond in time.</p></body></html>";
listeners.push(async (message) => {
  if (message.method !== "Fetch.requestPaused") return;
  const { requestId, request } = message.params;
  const path = new URL(request.url).pathname;
  if (path === "/api/analyze/part") {
    const body = JSON.parse(request.postData ?? "{}");
    traffic.parts.push(body);
    const action = plan.part(body, traffic.parts.length);
    if (plan.delayMs) await sleep(plan.delayMs);
    if (action === "gateway504") return fulfill(requestId, 504, "text/html", GATEWAY_PAGE);
    return fulfill(requestId, 200, "application/json", JSON.stringify({ index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1200, analysis: modelAnswer(body.text) }));
  }
  if (path === "/api/analyze/merge") {
    let runId;
    try { runId = JSON.parse(request.postData ?? "{}").runId; } catch { runId = undefined; }
    traffic.merges.push({ runId });
    if (plan.merge(traffic.merges.length) === "gateway504") return fulfill(requestId, 504, "text/html", GATEWAY_PAGE);
    return send("Fetch.continueRequest", { requestId });
  }
  if (path === "/api/analyze") {
    traffic.single += 1;
    return fulfill(requestId, 500, "application/json", JSON.stringify({ error: "The single-request route must not be used." }));
  }
  return send("Fetch.continueRequest", { requestId });
});

// ------------------------------------------------------------------ Page helpers
const button = async () => {
  await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Run analysis|Analysing/.test(x.innerText)); b?.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(300);
  return evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /Run analysis|Analysing/.test(x.innerText));
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, width: Math.round(r.width), height: Math.round(r.height), disabled: b.disabled, label: b.innerText.trim(),
      uncovered: Boolean(hit && (hit === b || b.contains(hit))), inViewport: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth };
  })()`);
};
const textareaValue = () => evaluate("document.querySelector('#announcement-source')?.value ?? null");
const savedAnalysis = () => evaluate(`(JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null") || {}).analysis ?? null`);
const mouseClick = async ({ x, y }, clickCount = 1) => {
  await send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount });
  await send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount });
};
const tap = async ({ x, y }) => {
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
};
/** Watches one run until an error or a result appears; records the progress panel's stages (active one marked ▶). */
const watchRun = async (timeoutMs) => {
  const stages = [];
  let progressVisible = false;
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const state = await evaluate(`(() => {
      const panel = [...document.querySelectorAll('[role=status]')].find((node) => /Analysing the announcement/.test(node.innerText));
      const rect = panel?.getBoundingClientRect();
      const alert = [...document.querySelectorAll('[role=alert]')].find((node) => /could not be completed/.test(node.innerText));
      const saved = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null");
      return {
        stages: panel ? [...panel.querySelectorAll('li')].map((li) => (li.querySelector('.animate-spin') ? '▶ ' : '') + li.innerText.split('\\n')[0].trim()).join(' | ') : null,
        visible: Boolean(rect && rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0),
        alert: alert ? alert.innerText.replace(/\\s+/g, ' ').trim() : null,
        done: Boolean(saved && saved.analysis && saved.analysis.coverage),
      };
    })()`);
    if (state.stages && stages.at(-1) !== state.stages) stages.push(state.stages);
    if (state.visible) progressVisible = true;
    if (state.alert || state.done) return { ...state, stages, progressVisible };
    await sleep(120);
  }
  throw new Error("timed out waiting for the analysis to finish");
};
const startNotice = async () => {
  await go("/");
  await evaluate("localStorage.clear(); sessionStorage.clear(); true");
  await go("/");
  await evaluate(`[...document.querySelectorAll('button')].find((b) => /New Notice/.test(b.innerText))?.click(); true`);
  await sleep(800);
  await evaluate("document.querySelector('#announcement-source').focus(); true");
  await send("Input.insertText", { text: PASTED });
  await sleep(500);
  // Counts clicks that reach the Run analysis button, to show that a double click/tap really was two clicks.
  await evaluate(`window.__runClicks = 0; document.addEventListener('click', (event) => { if (event.target.closest('button') && /Run analysis|Analysing/.test(event.target.closest('button').innerText)) window.__runClicks += 1; }, true); true`);
};
const runClicks = () => evaluate("window.__runClicks ?? 0");
/** The Run analysis button's state right now (no scrolling). */
const buttonState = () => evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Run analysis|Analysing/.test(x.innerText)); return b ? { disabled: b.disabled, label: b.innerText.trim() } : null; })()`);
const checkResult = (label, a, expectedMode) => {
  check(`${label}: result saved with ${expectedMode} coverage`, a?.coverage?.mode === expectedMode, a ? `mode ${a.coverage?.mode}, ${a.coverage?.analyzedParagraphs}/${a.coverage?.totalParagraphs} paragraphs, ${a.coverage?.parts} part(s)` : "no result");
  if (!a) return;
  check(`${label}: complete, every paragraph analysed`, a.quality?.status === "complete" && a.coverage.analyzedParagraphs === a.coverage.totalParagraphs, `status ${a.quality?.status}, ${a.quality?.verifiedFindings} verified, ${a.quality?.omittedFindings} omitted`);
  check(`${label}: every citation quotes the pasted text verbatim`, a.evidence.length > 0 && a.evidence.every((anchor) => norm(PASTED).includes(norm(anchor.quote))), `${a.evidence.length} citations`);
  const deadline = a.importantDates.find((item) => /30 Juli 2027/.test(item.detail));
  check(`${label}: the deadline is a cited finding`, Boolean(deadline?.evidenceId), deadline ? `${deadline.detail} → ${deadline.evidenceId} (${deadline.support ?? "no support field"})` : "missing");
};

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/analyze*" }] });

  // ================================================================== Desktop
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await startNotice();
  check("desktop: pasted text is in the text area", (await textareaValue()) === PASTED, `${PASTED.length} characters`);
  let box = await button();
  check("desktop: Run analysis is enabled and not covered", box && !box.disabled && box.uncovered && box.inViewport, JSON.stringify(box));

  // Run 1: real double click; the part succeeds (slowly), the merge gets a platform 504 page.
  plan.part = () => "ok";
  plan.merge = (n) => (n === 1 ? "gateway504" : "continue");
  plan.delayMs = 1500;
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await mouseClick(box, 1);
  await mouseClick(box, 2);
  const afterDoubleClick = await buttonState();
  let run = await watchRun(60_000);
  console.log(`  desktop run 1 stages: ${run.stages.join("  →  ")}`);
  check("desktop: progress was visible while running", run.progressVisible && run.stages.some((s) => /▶ Analysing the text/.test(s)), run.stages[0] ?? "no progress panel");
  const desktopClicks = await runClicks();
  check("desktop: a real double click sends one analysis; the button is disabled while it runs",
    afterDoubleClick?.disabled && /Analysing/.test(afterDoubleClick.label) && traffic.parts.length === 1 && traffic.merges.length === 1,
    `2 mouse clicks dispatched, ${desktopClicks} reached the enabled button, button "${afterDoubleClick?.label}" disabled=${afterDoubleClick?.disabled}; ${traffic.parts.length} part, ${traffic.merges.length} merge`);
  check("desktop: the single-request route is never used", traffic.single === 0, `${traffic.single} requests`);
  check("desktop: a short text is one part of one", traffic.parts[0]?.total === 1 && traffic.parts[0]?.text === PASTED, `index ${traffic.parts[0]?.index} of ${traffic.parts[0]?.total}`);
  check("desktop: merge 504 shows a clear error, not a result", Boolean(run.alert) && /HTTP 504/.test(run.alert) && /parts already analysed are kept/.test(run.alert) && !(await savedAnalysis()), run.alert ?? "no error shown");
  check("desktop: the pasted text is kept after the failure", (await textareaValue()) === PASTED);
  box = await button();
  check("desktop: Run analysis is enabled again and not covered", box && !box.disabled && box.uncovered && /Run analysis/.test(box.label), JSON.stringify(box));
  await shot("desktop-1-error");

  // Run 2: retry without pasting again; the analysed part is reused, only the merge is repeated.
  plan.delayMs = 0;
  await mouseClick(box, 1);
  run = await watchRun(60_000);
  console.log(`  desktop run 2 stages: ${run.stages.join("  →  ")}`);
  check("desktop: retry sends no part again, only the merge", traffic.parts.length === 1 && traffic.merges.length === 2, `${traffic.parts.length} part, ${traffic.merges.length} merges`);
  check("desktop: one run id for the job, kept across the retry", Boolean(traffic.parts[0]?.runId) && traffic.merges.every((merge) => merge.runId === traffic.parts[0].runId), `${traffic.parts[0]?.runId}`);
  check("desktop: no error after the retry", !run.alert, run.alert ?? "");
  checkResult("desktop", await savedAnalysis(), "single");
  await shot("desktop-2-workspace");
  await go("/analysis-brief");
  const desktopBrief = await evaluate("document.body.innerText");
  check("desktop: the Analysis Brief shows the pasted text's findings", /Lomba Esai Lingkungan Mahasiswa 2027/.test(desktopBrief) && /30 Juli 2027/.test(desktopBrief) && /lomba-esai@example\.org/.test(desktopBrief));
  await shot("desktop-3-brief");

  // ================================================================== Mobile
  traffic.parts.length = 0; traffic.merges.length = 0;
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await startNotice();
  const area = await evaluate(`(() => { const t = document.querySelector('#announcement-source'); const r = t.getBoundingClientRect(); return { width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), focused: document.activeElement === t, overflow: document.documentElement.scrollWidth - innerWidth }; })()`);
  check("mobile: text area is usable (fits the screen, focused, holds the pasted text)", area.width >= 300 && area.right <= 390 && area.height >= 200 && area.focused && (await textareaValue()) === PASTED, JSON.stringify(area));
  check("mobile: no horizontal overflow", area.overflow <= 1, `${area.overflow}px`);
  box = await button();
  check("mobile: Run analysis is visible, enabled and not covered", box && !box.disabled && box.uncovered && box.inViewport && box.height >= 30, JSON.stringify(box));
  await shot("mobile-1-ingest");

  // Run 1: every part request gets a platform 504 page (the whole text, then its smaller pieces). Double tap.
  plan.part = () => "gateway504";
  plan.merge = () => "continue";
  plan.delayMs = 1200;
  await tap(box);
  await sleep(60);
  await tap(box);
  const afterDoubleTap = await buttonState();
  run = await watchRun(60_000);
  console.log(`  mobile run 1 stages: ${run.stages.join("  →  ")}`);
  const whole = traffic.parts.filter((part) => part.total === 1);
  const pieces = traffic.parts.filter((part) => part.total > 1);
  const mobileClicks = await runClicks();
  check("mobile: a double tap starts one analysis; the button is disabled while it runs",
    mobileClicks >= 1 && afterDoubleTap?.disabled && whole.length === 1,
    `2 taps dispatched, ${mobileClicks} reached the enabled button, button "${afterDoubleTap?.label}" disabled=${afterDoubleTap?.disabled}; ${whole.length} whole-text request`);
  check("mobile: progress was visible, including the retry", run.progressVisible && run.stages.some((s) => /▶ Retrying in smaller pieces/.test(s)), run.stages.at(-1) ?? "no progress panel");
  check("mobile: the 504 is retried once, in smaller pieces covering the text, never resent unchanged",
    pieces.length >= 2 && pieces.every((part) => part.total === pieces.length && part.text.length < PASTED.length) && new Set(pieces.map((part) => part.index)).size === pieces.length && norm(pieces.map((part) => part.text).join(" ")) === norm(PASTED),
    `${traffic.parts.length} requests: 1 whole + ${pieces.length} pieces`);
  check("mobile: no merge and no result when nothing could be analysed", traffic.merges.length === 0 && !(await savedAnalysis()));
  check("mobile: clear error naming the timeout", Boolean(run.alert) && /No part of the document could be analysed/.test(run.alert) && /HTTP 504/.test(run.alert), run.alert ?? "no error");
  check("mobile: the pasted text is kept", (await textareaValue()) === PASTED);
  check("mobile: the single-request route is never used", traffic.single === 0);
  box = await button();
  check("mobile: Run analysis is enabled again and not covered", box && !box.disabled && box.uncovered && box.inViewport, JSON.stringify(box));
  await shot("mobile-2-error");

  // Run 2: retry without pasting again. Two clicks in the same task, before React re-renders and disables
  // the button: both reach the handler, and the in-flight guard lets only one analysis start.
  const before = traffic.parts.length;
  const clicksBefore = await runClicks();
  plan.part = () => "ok";
  plan.delayMs = 800;
  await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /Run analysis/.test(x.innerText)); b.click(); b.click(); return true; })()`);
  run = await watchRun(60_000);
  console.log(`  mobile run 2 stages: ${run.stages.join("  →  ")}`);
  const sameTaskClicks = (await runClicks()) - clicksBefore;
  check("mobile: two clicks reaching the handler start one analysis (in-flight guard)", sameTaskClicks === 2 && traffic.parts.length - before === 1, `${sameTaskClicks} clicks handled, ${traffic.parts.length - before} part request`);
  check("mobile: retry sends the text once more and merges once", traffic.parts.length - before === 1 && traffic.merges.length === 1, `${traffic.parts.length - before} part, ${traffic.merges.length} merge`);
  check("mobile: no error after the retry", !run.alert, run.alert ?? "");
  checkResult("mobile", await savedAnalysis(), "single");
  await shot("mobile-3-workspace");
  await go("/analysis-brief");
  const mobileBrief = await evaluate(`({ text: document.body.innerText, overflow: document.documentElement.scrollWidth - innerWidth })`);
  check("mobile: the Analysis Brief shows the findings without horizontal overflow", /30 Juli 2027/.test(mobileBrief.text) && /Lomba Esai Lingkungan Mahasiswa 2027/.test(mobileBrief.text) && mobileBrief.overflow <= 1, `${mobileBrief.overflow}px overflow`);
  await shot("mobile-4-brief");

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
