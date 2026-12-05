"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  FileText,
  Loader2,
  Play,
  ScanText,
  Trash2,
  Upload,
} from "lucide-react";
import { useAnnouncement } from "./announcement-provider";
import { documentParagraphs, MAX_SOURCE_CHARS, planParts, PART_TARGET_CHARS } from "@/lib/analysis/chunk-plan";

// Extensions and MIME types: mobile pickers filter by MIME type, desktop pickers by extension.
const ACCEPTED = ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";
const number = (value: number) => value.toLocaleString("en-US");

type StepState = "todo" | "active" | "done" | "skipped" | "error";
const STEP_STYLE: Record<StepState, string> = {
  todo: "border-slate-300 bg-white text-slate-600",
  active: "border-blue-500 bg-blue-50 text-blue-900",
  done: "border-emerald-400 bg-emerald-50 text-emerald-900",
  skipped: "border-slate-200 bg-slate-50 text-slate-500",
  error: "border-rose-300 bg-rose-50 text-rose-900",
};

/**
 * Ingest New Announcement Corpus: a large text area with a live character count, file upload with
 * extraction status, and the Upload → Extract → Run Analysis sequence. The UI character limit
 * (MAX_SOURCE_CHARS) is independent of provider request limits: long documents are analysed in parts.
 */
export function IngestPanel() {
  const { source, paragraphPages, uploadedFile, isLoading, isExtracting, error, changeSource, prepareBrief, uploadDocument, loadCanonicalDemo, startNewInvestigation } = useAnnouncement();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const [lastUpload, setLastUpload] = useState<string | null>(null);

  const length = source.length;
  const trimmed = source.trim();
  const overLimit = length > MAX_SOURCE_CHARS;
  const nearLimit = !overLimit && length > MAX_SOURCE_CHARS * 0.9;
  const paragraphs = trimmed ? documentParagraphs(trimmed).length : 0;
  const parts = trimmed.length > PART_TARGET_CHARS ? planParts(trimmed).length : trimmed ? 1 : 0;
  const pages = paragraphPages.filter((page): page is number => typeof page === "number");
  const pageCount = pages.length ? Math.max(...pages) : 0;
  const validation = overLimit
    ? `The text is ${number(length - MAX_SOURCE_CHARS)} characters over the ${number(MAX_SOURCE_CHARS)}-character limit. Remove some text before running the analysis; nothing is cut automatically.`
    : null;

  // On a phone the error box can be above the visible area (the user tapped a button further down).
  useEffect(() => {
    if (error) errorRef.current?.scrollIntoView({ block: "nearest" });
  }, [error]);

  // Pasted or extracted text is kept in local storage by the provider; leaving during an analysis asks first.
  useEffect(() => {
    if (!isLoading) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isLoading]);

  const upload = (file: File | undefined) => {
    if (!file) return;
    if (trimmed && !uploadedFile && !window.confirm("Replace the pasted text with the text extracted from this file?")) return;
    setLastUpload(file.name);
    void uploadDocument(file);
  };
  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    upload(event.target.files?.[0]);
    event.target.value = "";
  };
  const clear = () => {
    if (trimmed && !window.confirm("Clear the announcement text? This cannot be undone.")) return;
    startNewInvestigation();
  };

  const uploadState: StepState = uploadedFile ? "done" : isExtracting ? "done" : trimmed ? "skipped" : "todo";
  const extractState: StepState = isExtracting ? "active" : uploadedFile ? "done" : error && lastUpload && !uploadedFile ? "error" : trimmed ? "skipped" : "todo";
  const runState: StepState = isLoading ? "active" : validation ? "error" : trimmed ? "todo" : "todo";
  const extractLabel = isExtracting
    ? `Extracting text from ${lastUpload ?? "the file"}...`
    : uploadedFile
      ? `${number(paragraphs)} paragraphs${pageCount ? ` · ${pageCount} page${pageCount === 1 ? "" : "s"}` : ""} extracted`
      : trimmed ? "Not needed for pasted text" : "Waiting for a file";

  return (
    // Phones: the page scrolls (no inner scroll area around the text area); desktop keeps the fixed frame.
    <div className="w-full bg-[#f7f9fb] p-4 sm:p-6 lg:h-full lg:overflow-y-auto lg:p-8">
      <div className="mx-auto w-full max-w-5xl space-y-5">
        <header className="space-y-2">
          <h2 className="font-serif font-bold text-2xl sm:text-3xl text-slate-900">Ingest New Announcement Corpus</h2>
          <p className="text-sm text-slate-600 max-w-3xl">
            Paste the full announcement or upload a document. The analysis cites the paragraph and page for every finding; long documents are analysed in parts and nothing is cut.
          </p>
          <ul className="flex flex-wrap gap-2 pt-1 font-mono text-[11px] text-slate-600" aria-label="Supported inputs">
            {[["PDF", FileText], ["DOCX", FileText], ["TXT", FileText], ["Paste text", ClipboardPaste]].map(([label, Icon]) => {
              const IconComponent = Icon as typeof FileText;
              return (
                <li key={label as string} className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-slate-300 bg-white">
                  <IconComponent size={13} className="text-blue-700" aria-hidden />
                  {label as string}
                </li>
              );
            })}
          </ul>
        </header>

        <section
          className={`relative rounded-xl border bg-white shadow-xs transition-colors ${dragging ? "border-blue-500 ring-2 ring-blue-200" : "border-slate-300"}`}
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); upload(event.dataTransfer.files?.[0]); }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5">
            <label htmlFor="announcement-source" className="font-mono text-xs font-semibold uppercase text-slate-700">
              Raw announcement text
            </label>
            <div className="flex items-center gap-3">
              <span
                id="announcement-count"
                aria-live="polite"
                className={`font-mono text-[11px] tabular-nums ${overLimit ? "text-rose-700 font-bold" : nearLimit ? "text-amber-700 font-semibold" : "text-slate-500"}`}
              >
                {number(length)} / {number(MAX_SOURCE_CHARS)} characters
              </span>
              {trimmed && (
                <button type="button" onClick={clear} className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-700 cursor-pointer">
                  <Trash2 size={12} aria-hidden /> Clear
                </button>
              )}
            </div>
          </div>

          {uploadedFile && (
            <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-700">
              <FileText size={14} className="text-blue-700" aria-hidden />
              <span className="font-semibold truncate max-w-[60%]">{uploadedFile.name}</span>
              <span className="font-mono text-[11px] text-slate-500">{uploadedFile.type} · {number(Math.round(uploadedFile.size / 1024))} KB</span>
            </div>
          )}

          <textarea
            id="announcement-source"
            value={source}
            onChange={(event) => changeSource(event.target.value)}
            aria-describedby="announcement-count announcement-validation"
            aria-invalid={overLimit}
            spellCheck={false}
            placeholder="Paste the full announcement, guideline or circular here, or drop a PDF, DOCX or TXT file on this box..."
            className="block w-full min-h-[50vh] sm:min-h-[56vh] resize-y rounded-b-xl p-4 font-mono text-base sm:text-[13px] leading-relaxed text-slate-800 outline-none focus:ring-2 focus:ring-inset focus:ring-blue-600"
          />

          {dragging && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-blue-50/80 text-sm font-semibold text-blue-900">
              Drop the file to extract its text
            </div>
          )}
        </section>

        <div id="announcement-validation" className="space-y-2" aria-live="polite">
          {validation && (
            <p className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rose-600" aria-hidden /> {validation}
            </p>
          )}
          {error && (
            <div ref={errorRef} role="alert" className="flex items-start gap-2 rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs text-rose-900">
              <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rose-600" aria-hidden />
              <div>
                <p className="font-semibold">The analysis could not be completed</p>
                <p className="leading-relaxed">{error}</p>
                <p className="mt-1 text-rose-800">Your text is kept; you can run the analysis again.</p>
              </div>
            </div>
          )}
          {!validation && parts > 1 && (
            <p className="text-xs text-slate-600">
              {number(paragraphs)} paragraphs. This document will be analysed in {parts} parts and then combined; every part is listed in the result.
            </p>
          )}
        </div>

        {/* Upload → Extract → Run Analysis */}
        <ol className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr] sm:items-stretch" aria-label="Analysis steps">
          <li className={`rounded-lg border p-3 ${STEP_STYLE[uploadState]}`}>
            {/* Visually hidden rather than display:none: some mobile browsers and in-app web views ignore a
                programmatic click on an input that is not rendered. The visible button opens it. */}
            <input ref={fileInputRef} type="file" accept={ACCEPTED} onChange={onFile} className="sr-only" tabIndex={-1} aria-hidden="true" />
            <span className="block font-mono text-[10px] uppercase tracking-wider opacity-80">Step 1 · optional</span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isExtracting || isLoading}
              className="mt-1 inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs sm:min-h-0 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60 cursor-pointer"
            >
              <Upload size={14} aria-hidden /> {uploadedFile ? "Upload another file" : "Upload document"}
            </button>
          </li>
          <li aria-hidden className="hidden items-center justify-center text-slate-400 sm:flex"><ArrowRight size={18} /></li>
          <li aria-hidden className="flex items-center justify-center text-slate-400 sm:hidden"><ArrowDown size={16} /></li>
          <li className={`rounded-lg border p-3 ${STEP_STYLE[extractState]}`}>
            <span className="block font-mono text-[10px] uppercase tracking-wider opacity-80">Step 2 · extract text</span>
            <span className="mt-1 flex items-center gap-1.5 text-xs font-semibold">
              {isExtracting ? <Loader2 size={14} className="animate-spin" aria-hidden /> : uploadedFile ? <CheckCircle2 size={14} aria-hidden /> : <ScanText size={14} aria-hidden />}
              {extractLabel}
            </span>
          </li>
          <li aria-hidden className="hidden items-center justify-center text-slate-400 sm:flex"><ArrowRight size={18} /></li>
          <li aria-hidden className="flex items-center justify-center text-slate-400 sm:hidden"><ArrowDown size={16} /></li>
          <li className={`rounded-lg border p-3 ${STEP_STYLE[runState]}`}>
            <span className="block font-mono text-[10px] uppercase tracking-wider opacity-80">Step 3 · analyse</span>
            <button
              type="button"
              onClick={() => void prepareBrief()}
              disabled={!trimmed || isLoading || isExtracting || overLimit}
              className="mt-1 inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs sm:min-h-0 font-semibold text-white shadow-xs hover:bg-blue-700 disabled:bg-slate-300 cursor-pointer"
            >
              {isLoading ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Play size={14} aria-hidden />}
              {isLoading ? "Analysing..." : "Run analysis"}
            </button>
          </li>
        </ol>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 text-xs text-slate-500">
          <span>Text is sent to the configured AI provider only when you run the analysis.</span>
          <button type="button" onClick={loadCanonicalDemo} className="rounded-md bg-slate-100 px-3 py-1.5 font-medium text-slate-700 hover:bg-slate-200 cursor-pointer">
            Load NSIG 2026 sample
          </button>
        </div>
      </div>
    </div>
  );
}

/** Real progress of the current analysis (parts done, retries, merging), not a simulated sequence. */
export function AnalysisProgressPanel() {
  const { progress, source } = useAnnouncement();
  const multi = progress && progress.total > 1;
  const stage = progress?.stage ?? "analyzing";
  const retry: Array<{ label: string; state: StepState }> = progress && (stage === "retrying" || (progress.failed > 0 && stage === "merging"))
    ? [{ label: multi ? "Retrying failed parts in smaller pieces" : "Retrying in smaller pieces", state: stage === "retrying" ? "active" : "done" }]
    : [];
  const stages: Array<{ label: string; state: StepState; detail?: string }> = multi
    ? [
        { label: "Text extracted and split into parts", state: "done", detail: `${number(source.trim().length)} characters · ${progress.total} parts` },
        { label: "Analysing parts", state: stage === "analyzing" ? "active" : "done", detail: `${progress.completed} of ${progress.total} done${progress.failed ? ` · ${progress.failed} failed` : ""}` },
        ...retry,
        { label: "Combining parts and mapping evidence", state: stage === "merging" ? "active" : "todo" },
      ]
    : [
        { label: "Text ready", state: "done", detail: `${number(source.trim().length)} characters` },
        { label: "Analysing the text", state: stage === "analyzing" ? "active" : "done" },
        ...retry,
        { label: "Mapping evidence", state: stage === "merging" ? "active" : "todo" },
      ];
  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center bg-white/95 p-6 backdrop-blur-xs lg:items-center" role="status" aria-live="polite">
      {/* Sticky on phones: the panel behind can be taller than the screen, so the card stays in view. */}
      <div className="sticky top-20 w-full max-w-lg space-y-5 rounded-xl border border-slate-300 bg-white p-6 shadow-lg sm:p-8">
        <div className="flex items-center gap-3">
          <Loader2 size={22} className="animate-spin text-blue-700" aria-hidden />
          <h2 className="font-serif text-xl font-bold text-slate-900">Analysing the announcement</h2>
        </div>
        <ol className="space-y-2 font-mono text-xs">
          {stages.map((stage) => (
            <li key={stage.label} className={`flex items-center justify-between gap-3 rounded border p-2.5 ${STEP_STYLE[stage.state]}`}>
              <span className="flex items-center gap-2">
                {stage.state === "active" ? <Loader2 size={13} className="animate-spin" aria-hidden /> : stage.state === "done" ? <CheckCircle2 size={13} aria-hidden /> : <span className="h-3 w-3 rounded-full border border-current" aria-hidden />}
                {stage.label}
              </span>
              {stage.detail && <span className="text-right opacity-80">{stage.detail}</span>}
            </li>
          ))}
        </ol>
        {multi && <p className="text-xs text-slate-500">Long documents take about a minute. Parts that fail are retried in smaller pieces; anything still missing is listed in the result.</p>}
      </div>
    </div>
  );
}
