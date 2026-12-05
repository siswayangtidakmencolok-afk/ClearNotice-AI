/**
 * Mobile check for the ingest screen: paste and upload on a phone-sized viewport with touch input.
 *
 *   node tests/e2e/mobile-ingest.e2e.mjs <baseUrl> [--out <dir>]
 *
 * Start the server so no AI provider can be reached, e.g.
 *   AI_PROVIDER_ORDER=ariaseta DOCUMENT_PROVIDER_ORDER=ariaseta ARIASETA_BASE_URL=http://127.0.0.1:9 npx next start -p 3108
 *
 * Headless Chrome over the DevTools protocol (no extra dependency), 390×844, mobile, touch events:
 * - taps, a real clipboard paste (the browser's paste command), and the native file chooser (intercepted:
 *   the test checks that a tap opens it, then supplies the file);
 * - /api/analyze/part is answered by a stand-in model; /api/extract and /api/analyze/merge are real.
 * Emulation is not a phone: on-device keyboards, paste menus and file managers still need manual checks.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const BASE = process.argv[2] ?? "http://localhost:3108";
const OUT = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : undefined;
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PORT = 9500 + Math.floor(Math.random() * 40);
const STORAGE_KEY = "clearnotice_investigation_state_v2";
const DOCX = fileURLToPath(new URL("../fixtures/ecosentra-v2.docx", import.meta.url));
const WORK = mkdtempSync(join(tmpdir(), "cn-mobile-"));

const SHORT = [
  "Pengumuman Lomba Esai Lingkungan Mahasiswa 2027",
  "Panitia Forum Hijau Kampus membuka lomba esai untuk mahasiswa aktif program sarjana dan diploma di seluruh Indonesia.",
  "Batas akhir pengiriman esai adalah 30 Juli 2027 pukul 23.59 WIB melalui formulir daring panitia.",
  "Pertanyaan dapat dikirim ke lomba-esai@example.org selama masa pendaftaran.",
].join("\n\n");
const LONG = Array.from({ length: 400 }, (_, i) => `Paragraf ${i + 1}. Peserta wajib mengirim dokumen persyaratan lengkap sebelum batas akhir yang ditentukan panitia.`).join("\n\n");

/** A minimal one-page PDF with selectable text. */
function tinyPdf(text) {
  const stream = `BT /F1 12 Tf 40 760 Td (${text}) Tj ET`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  let body = "%PDF-1.4\n";
  const offsets = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return body;
}
const PDF = join(WORK, "pengumuman.pdf");
writeFileSync(PDF, tinyPdf("Batas akhir pengiriman proposal adalah 30 Juli 2027 pukul 23.59 WIB melalui portal."));

function modelAnswer(text) {
  const finding = (label, detail, sourceQuote) => ({ label, detail, sourceQuote });
  const none = finding("Not stated", "", "");
  const a = {
    overview: { subject: "Lomba Esai Lingkungan Mahasiswa 2027", category: "Competition", summary: "Lomba esai untuk mahasiswa aktif.", audience: "Mahasiswa aktif", organizer: none, location: none },
    announcementType: none, keyFacts: [], importantDates: [], benefits: [], contacts: [], eligibility: [], requirements: [], teamRequirements: [], submissionSteps: [],
    costsAndFees: [], actionItems: [], warnings: [], unknowns: [], nextSteps: [], translation: { sourceLanguage: "id", needed: false, summary: "", keyPoints: [] },
  };
  for (const paragraph of text.split(/\n\s*\n/).map((item) => item.trim()).filter(Boolean)) {
    if (paragraph.split(/\s+/).length < 6) continue;
    const date = paragraph.match(/\b\d{1,2} Juli 2027 pukul 23\.59 WIB/);
    if (date) a.importantDates.push({ label: "Batas akhir", detail: date[0], originalWording: date[0], sourceQuote: paragraph, status: "stated", precision: "exact" });
    else a.keyFacts.push(finding("Ketentuan", paragraph, paragraph));
  }
  return a;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: Boolean(ok), detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), "cn-e2e-"))}`, "about:blank"], { stdio: "ignore" });
let targets;
for (let i = 0; i < 60 && !targets; i += 1) { try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); } catch { await sleep(250); } }
const ws = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
await new Promise((resolve) => ws.addEventListener("open", resolve));
let nextId = 0;
const pending = new Map();
const events = [];
const listeners = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); return; }
  events.push(message);
  listeners.forEach((listener) => listener(message));
});
const send = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const evaluate = async (expression) => {
  const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
  if (reply.result?.exceptionDetails) throw new Error(`page error: ${reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text}`);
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
const tap = async ({ x, y }) => {
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(400);
};
const FIND = {
  newNotice: `[...document.querySelectorAll('button')].find((b) => /New Notice/.test(b.innerText))`,
  textarea: `document.querySelector('#announcement-source')`,
  run: `[...document.querySelectorAll('button')].find((b) => /Run analysis|Analysing/.test(b.innerText))`,
  upload: `[...document.querySelectorAll('button')].find((b) => /Upload (document|another file)/.test(b.innerText))`,
};
/** Scrolls an element into view and reports its size, position and whether a tap at its centre reaches it. */
const target = async (find) => {
  await evaluate(`(() => { ${find}?.scrollIntoView({ block: 'center' }); return true; })()`);
  await sleep(300);
  return evaluate(`(() => {
    const el = ${find};
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, width: Math.round(r.width), height: Math.round(r.height), disabled: Boolean(el.disabled), uncovered: Boolean(hit && (hit === el || el.contains(hit))), inViewport: r.top >= 0 && r.bottom <= innerHeight };
  })()`);
};
const value = () => evaluate(`${FIND.textarea}?.value ?? null`);
/** The browser's own paste command with the given clipboard contents (what a paste menu or keyboard does). */
const nativePaste = async (text) => {
  await evaluate(`navigator.clipboard.writeText(${JSON.stringify(text)}).then(() => true)`);
  await send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2, commands: ["paste"] });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "v", code: "KeyV", windowsVirtualKeyCode: 86, modifiers: 2 });
  await sleep(600);
};
const waitFor = async (expression, timeoutMs, label) => {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (await evaluate(expression)) return true; await sleep(250); }
  throw new Error(`timed out waiting for ${label}`);
};
const newNotice = async () => {
  await go("/");
  await evaluate("localStorage.clear(); sessionStorage.clear(); true");
  await go("/");
  await tap(await target(FIND.newNotice));
  await sleep(500);
};

try {
  await send("Page.enable");
  await send("Runtime.enable");
  await send("DOM.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Browser.grantPermissions", { origin: new URL(BASE).origin, permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] });
  const partRequests = [];
  await send("Fetch.enable", { patterns: [{ urlPattern: "*/api/analyze/part*" }] });
  listeners.push(async (message) => {
    if (message.method !== "Fetch.requestPaused") return;
    const body = JSON.parse(message.params.request.postData ?? "{}");
    partRequests.push(body);
    await sleep(1500);
    send("Fetch.fulfillRequest", { requestId: message.params.requestId, responseCode: 200, responseHeaders: [{ name: "Content-Type", value: "application/json" }], body: Buffer.from(JSON.stringify({ index: body.index, provider: "ariaseta", modelId: "qwen3.7-plus", durationMs: 1, analysis: modelAnswer(body.text) })).toString("base64") });
  });

  // ------------------------------------------------------------------ Paste
  await newNotice();
  const notice = await target(FIND.newNotice);
  check("New Notice: touch target at least 44 px tall", notice && notice.height >= 44, JSON.stringify(notice));
  const area = await target(FIND.textarea);
  check("text area: shown after New Notice and reachable by a tap", area && area.uncovered, JSON.stringify(area));
  await tap(area);
  const field = await evaluate(`(() => { const t = ${FIND.textarea}; const cs = getComputedStyle(t);
    let n = t.parentElement, scrollers = 0; while (n) { if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n !== document.scrollingElement) scrollers += 1; n = n.parentElement; }
    return { focused: document.activeElement === t, readOnly: t.readOnly, userSelect: cs.userSelect, fontSize: parseFloat(cs.fontSize), scrollers }; })()`);
  check("text area: a tap focuses it; editable and selectable", field.focused && !field.readOnly && field.userSelect !== "none", JSON.stringify(field));
  check("text area: font size at least 16 px (iOS does not zoom on focus)", field.fontSize >= 16, `${field.fontSize}px`);
  check("text area: no scrolling area around it (the page scrolls)", field.scrollers === 0, `${field.scrollers} scrolling ancestors`);
  await nativePaste(SHORT);
  check("native paste (short): the text arrives unchanged", (await value()) === SHORT);
  check("character counter matches", (await evaluate(`document.querySelector('#announcement-count').innerText`)).startsWith(`${SHORT.length.toLocaleString("en-US")} /`));
  await evaluate(`(() => { ${FIND.textarea}.select(); return true; })()`);
  await nativePaste(LONG);
  check(`native paste (long, ${LONG.length.toLocaleString("en-US")} characters): the text arrives unchanged`, (await value()) === LONG);
  check("character counter matches the long text", (await evaluate(`document.querySelector('#announcement-count').innerText`)).startsWith(`${LONG.length.toLocaleString("en-US")} /`));
  let run = await target(FIND.run);
  check("Run analysis: enabled, at least 44 px tall, not covered", run && !run.disabled && run.height >= 44 && run.uncovered && run.inViewport, JSON.stringify(run));
  check("no horizontal overflow", (await evaluate("document.documentElement.scrollWidth - innerWidth")) <= 1);
  await shot("mobile-1-pasted");

  // Keyboard open: about half of the screen remains.
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 460, deviceScaleFactor: 3, mobile: true });
  await sleep(500);
  run = await target(FIND.run);
  check("small screen (keyboard open): Run analysis can be scrolled to and is not covered", run && run.uncovered && run.inViewport, JSON.stringify(run));
  const upload = await target(FIND.upload);
  check("small screen (keyboard open): Upload can be scrolled to and is not covered", upload && upload.uncovered && upload.inViewport, JSON.stringify(upload));
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await sleep(500);

  // Paste a short text after New Notice and run the analysis.
  await newNotice();
  await tap(await target(FIND.textarea));
  await nativePaste(SHORT);
  partRequests.length = 0;
  await tap(await target(FIND.run));
  let progressSeen = false;
  const end = Date.now() + 60_000;
  let finished = false;
  while (Date.now() < end && !finished) {
    const state = await evaluate(`(() => { const panel = [...document.querySelectorAll('[role=status]')].find((node) => /Analysing the announcement/.test(node.innerText));
      const card = panel?.firstElementChild?.getBoundingClientRect(); const saved = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "null");
      return { cardInView: Boolean(card && card.top >= 0 && card.top < innerHeight && card.height > 0), done: Boolean(saved && saved.analysis && saved.analysis.coverage), alert: document.querySelector('[role=alert]')?.innerText ?? null }; })()`);
    if (state.cardInView) { if (!progressSeen) await shot("mobile-2-progress"); progressSeen = true; }
    finished = state.done || Boolean(state.alert);
    if (!finished) await sleep(150);
  }
  check("paste → Run analysis: the progress card is on screen while it runs", progressSeen);
  const analysis = await evaluate(`(JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEY)}) || "{}")).analysis ?? null`);
  check("paste → Run analysis: one part request, result saved with cited findings", partRequests.length === 1 && analysis?.coverage?.mode === "single" && analysis.evidence.length > 0, analysis ? `${analysis.evidence.length} citations, ${analysis.quality?.status}` : "no result");
  await go("/analysis-brief");
  check("paste → Run analysis: the Analysis Brief shows the deadline", /30 Juli 2027/.test(await evaluate("document.body.innerText")));
  await shot("mobile-3-brief");

  // ------------------------------------------------------------------ Upload
  await newNotice();
  await send("Page.setInterceptFileChooserDialog", { enabled: true });
  events.length = 0;
  const uploadButton = await target(FIND.upload);
  check("Upload: touch target at least 44 px tall, not covered", uploadButton && uploadButton.height >= 44 && uploadButton.uncovered, JSON.stringify(uploadButton));
  await tap(uploadButton);
  await sleep(600);
  const chooser = events.find((message) => message.method === "Page.fileChooserOpened");
  check("Upload: a tap opens the file chooser (single file)", chooser && chooser.params.mode === "selectSingle", chooser ? chooser.params.mode : "not opened");
  const accept = await evaluate("document.querySelector('input[type=file]').accept");
  check("file input accepts PDF, DOCX and TXT by extension and MIME type", [".pdf", ".docx", ".txt", "application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "text/plain"].every((item) => accept.split(",").includes(item)), accept);
  // Choose a PDF through the opened chooser.
  if (chooser) await send("DOM.setFileInputFiles", { files: [PDF], backendNodeId: chooser.params.backendNodeId });
  await waitFor(`(${FIND.textarea}?.value ?? '').includes('30 Juli 2027')`, 30_000, "PDF text");
  const pdfState = await evaluate(`({ text: ${FIND.textarea}.value, step: document.querySelector('[aria-label="Analysis steps"]')?.innerText.replace(/\\s+/g, ' ') ?? '' })`);
  check("Upload PDF from the chooser: text extracted into the text area", /Batas akhir pengiriman proposal/.test(pdfState.text), pdfState.step.match(/\d+ paragraphs?[^S]*/)?.[0] ?? "");
  await shot("mobile-4-pdf");

  // A DOCX labelled the way many phones label it (application/octet-stream), through the same input.
  const docxBase64 = readFileSync(DOCX).toString("base64");
  const pick = (name, type, base64) => evaluate(`(() => {
    const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
    const input = document.querySelector('input[type=file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await pick("panduan.docx", "application/octet-stream", docxBase64);
  await waitFor(`(${FIND.textarea}?.value ?? '').includes('Batas pengumpulan proposal teknis')`, 30_000, "DOCX text");
  check("Upload DOCX labelled application/octet-stream: extracted (was rejected before)", true, `${(await value()).length.toLocaleString("en-US")} characters`);
  await pick("pengumuman.txt", "", Buffer.from(SHORT).toString("base64"));
  await waitFor(`${FIND.textarea}?.value === ${JSON.stringify(SHORT)}`, 30_000, "TXT text");
  check("Upload TXT with no MIME label: extracted", true);

  // An unsupported file: a clear error, on screen.
  await pick("foto.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64"));
  await waitFor(`Boolean(document.querySelector('[role=alert]'))`, 30_000, "error");
  await sleep(500);
  const error = await evaluate(`(() => { const a = document.querySelector('[role=alert]'); const r = a.getBoundingClientRect(); return { text: a.innerText.replace(/\\s+/g, ' '), inView: r.top >= 0 && r.bottom <= innerHeight }; })()`);
  check("Upload unsupported file: clear error, visible on the small screen", /Unsupported document type/.test(error.text) && error.inView, error.text);
  check("Upload unsupported file: the previous text is kept", (await value()) === SHORT);
  await shot("mobile-5-unsupported");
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
