"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowUpFromLine, CheckCircle2, ExternalLink, FileText, GitCompareArrows, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { WorkspaceShell } from "./workspace-shell";
import { DocumentChat } from "./document-chat";
import { documentConversationFrom, type DocumentTurn } from "@/lib/history/document-conversation";
import type { DocumentProfile } from "@/lib/documents/profile";

type DocumentItem = {
  id: string; name: string; fileType: string; createdAt: string; chunkCount: number;
  file: { sizeBytes: number; mimeType: string; pageCount: number | null } | null;
  wordCount: number; charCount: number;
};
type UploadState =
  | { phase: "idle" }
  | { phase: "uploading"; name: string; percent: number }
  | { phase: "processing"; name: string }
  | { phase: "saved"; name: string; passages: number }
  | { phase: "failed"; name: string; message: string; file: File };

const ACCEPT = ".pdf,.docx,.txt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain";
const MAX_BYTES = 4 * 1024 * 1024;

const formatBytes = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const formatDate = (value: string) => { const date = new Date(value); return Number.isNaN(date.getTime()) ? value : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); };
const number = (value: number) => value.toLocaleString();

/** Sends the original file to /api/documents with upload progress; resolves only when the server has saved it. */
function uploadFile(file: File, onProgress: (percent: number) => void, onUploaded: () => void): Promise<{ documentId: string; chunkCount: number }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/documents");
    request.timeout = 90_000;
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)); };
    request.upload.onload = onUploaded;
    request.onload = () => {
      let body: { documentId?: string; chunkCount?: number; error?: string } = {};
      try { body = JSON.parse(request.responseText); } catch { /* not JSON */ }
      if (request.status === 201 && body.documentId) resolve({ documentId: body.documentId, chunkCount: body.chunkCount ?? 0 });
      else reject(new Error(body.error || `The document could not be saved (HTTP ${request.status}).`));
    };
    request.onerror = () => reject(new Error("The upload was interrupted. Check your connection and retry."));
    request.ontimeout = () => reject(new Error("The upload took too long. Retry, or try a smaller file."));
    const form = new FormData();
    form.set("file", file);
    request.send(form);
  });
}

/** Three vertical lines between compared documents: the middle one longer (stacked as horizontal lines on phones). */
function CompareDivider() {
  return (
    <div aria-hidden="true" className="flex items-center justify-center gap-1.5 py-2 sm:flex-col sm:gap-0 sm:px-3 sm:py-0">
      <div className="flex items-center gap-1.5 sm:h-full sm:flex-row sm:items-center sm:gap-1.5">
        <span className="h-px w-10 bg-slate-300 sm:h-1/2 sm:min-h-16 sm:w-px" />
        <span className="h-px w-16 bg-slate-400 sm:h-full sm:min-h-28 sm:w-px" />
        <span className="h-px w-10 bg-slate-300 sm:h-1/2 sm:min-h-16 sm:w-px" />
      </div>
    </div>
  );
}

function ProfileCard({ profile }: { profile: DocumentProfile }) {
  const rows: Array<[string, string]> = [
    ["Type", `${profile.fileType}${profile.kind ? ` · ${profile.kind}` : ""}`],
    ["File size", profile.sizeBytes != null ? formatBytes(profile.sizeBytes) : "Not recorded"],
    ["Pages", profile.pageCount != null ? number(profile.pageCount) : profile.fileType === "PDF" ? "Not recorded" : "No fixed pages"],
    ["Words", profile.wordCount ? number(profile.wordCount) : "Not recorded"],
    ["Characters", number(profile.charCount)],
    ["Searchable passages", number(profile.passages)],
    ["Uploaded", formatDate(profile.createdAt)],
  ];
  return (
    <article className="min-w-0 flex-1">
      <h4 className="break-words text-sm font-semibold text-slate-950">{profile.name}</h4>
      {profile.title && profile.title !== profile.name ? <p className="mt-0.5 break-words text-xs text-slate-600">{profile.title}</p> : null}
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {rows.map(([label, value]) => <div className="contents" key={label}><dt className="text-slate-500">{label}</dt><dd className="text-right font-medium text-slate-900 sm:text-left">{value}</dd></div>)}
      </dl>
      <div className="mt-3 border-t border-slate-200 pt-2">
        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">What it is about</p>
        <p className="mt-1 text-xs leading-5 text-slate-800">{profile.purpose ?? "No descriptive paragraph was found at the start of this document."}</p>
        {profile.headings.length ? <p className="mt-2 text-[11px] leading-5 text-slate-600">Opening sections: {profile.headings.join(" · ")}</p> : null}
      </div>
    </article>
  );
}

export function DocumentLibrary() {
  const [documents, setDocuments] = useState<DocumentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [upload, setUpload] = useState<UploadState>({ phase: "idle" });
  const [dragging, setDragging] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [listNote, setListNote] = useState("");
  const [consentToOpenRouter, setConsentToOpenRouter] = useState(false);
  const [comparison, setComparison] = useState<{ profiles: DocumentProfile[]; differences: string[] } | null>(null);
  const [comparing, setComparing] = useState(false);
  const [compareError, setCompareError] = useState("");
  /** A saved document conversation reopened from Activity History or the AI Assistant (?conversation=<id>). */
  const [resume, setResume] = useState<{ historyId: string; turns: DocumentTurn[] } | null>(null);
  const [resumeNote, setResumeNote] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  /** Reads the list from the server (never from browser state), so it shows exactly what is stored. */
  const load = useCallback(async () => {
    const response = await fetch("/api/documents", { cache: "no-store" });
    const body = await response.json().catch(() => ({})) as { documents?: DocumentItem[]; error?: string };
    if (!response.ok) throw new Error(body.error || "Document library is unavailable.");
    return body.documents ?? [];
  }, []);
  const refresh = useCallback(async () => {
    setLoading(true);
    try { setDocuments(await load()); setLoadError(""); }
    catch (error) { setLoadError(error instanceof Error ? error.message : "Document library is unavailable."); }
    finally { setLoading(false); }
  }, [load]);

  useEffect(() => {
    let active = true;
    load().then((items) => { if (active) { setDocuments(items); setLoadError(""); } })
      .catch((error: unknown) => { if (active) setLoadError(error instanceof Error ? error.message : "Document library is unavailable."); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [load]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("conversation");
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    let active = true;
    fetch(`/api/history/conversations/${id}`).then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const detail = await response.json() as { id: string; messages: Array<{ role: "user" | "assistant"; content: string; mode?: string; basis?: string[]; provider?: string }> };
      const conversation = documentConversationFrom(detail.messages);
      if (!active) return;
      if (!conversation.isDocument) { setResumeNote("That conversation is not about saved documents; continue it in the AI Assistant."); return; }
      setSelected(conversation.documentIds);
      setResume({ historyId: detail.id, turns: conversation.turns });
    }).catch(() => { if (active) setResumeNote("The saved conversation could not be opened. It may have been deleted."); });
    return () => { active = false; };
  }, []);

  const start = async (file?: File) => {
    if (!file || upload.phase === "uploading" || upload.phase === "processing") return;
    if (file.size > MAX_BYTES) { setUpload({ phase: "failed", name: file.name, file, message: "Documents must be 4 MB or smaller for reliable serverless upload." }); return; }
    setUpload({ phase: "uploading", name: file.name, percent: 0 });
    try {
      const saved = await uploadFile(file,
        (percent) => setUpload({ phase: "uploading", name: file.name, percent }),
        () => setUpload({ phase: "processing", name: file.name }));
      // "Saved" only after the server stored it and the stored list contains it.
      const items = await load();
      setDocuments(items); setLoadError("");
      if (!items.some((item) => item.id === saved.documentId)) throw new Error("The server reported the document as saved, but it is not in the stored list. Retry the upload.");
      setUpload({ phase: "saved", name: file.name, passages: saved.chunkCount });
    } catch (error) {
      setUpload({ phase: "failed", name: file.name, file, message: error instanceof Error ? error.message : "Document upload failed." });
    }
  };

  const remove = async (document: DocumentItem) => {
    if (!window.confirm(`Delete “${document.name}” from your library? Its text, passages and stored file are removed permanently. Saved conversations stay in Activity History.`)) return;
    setDeleting(document.id); setListNote("");
    try {
      const response = await fetch(`/api/documents/${document.id}`, { method: "DELETE" });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok && response.status !== 404) throw new Error(body.error || `The document could not be deleted (HTTP ${response.status}).`);
      setSelected((current) => current.filter((id) => id !== document.id));
      setComparison(null);
      await refresh();
      setListNote(`“${document.name}” was deleted.`);
    } catch (error) { setListNote(error instanceof Error ? error.message : "The document could not be deleted."); }
    finally { setDeleting(null); }
  };

  const compare = async () => {
    setComparing(true); setCompareError(""); setComparison(null);
    try {
      const response = await fetch("/api/documents/profiles", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ documentIds: selected.slice(0, 10) }) });
      const body = await response.json().catch(() => ({})) as { profiles?: DocumentProfile[]; differences?: string[]; error?: string };
      if (!response.ok || !body.profiles) throw new Error(body.error || `The documents could not be compared (HTTP ${response.status}).`);
      setComparison({ profiles: body.profiles, differences: body.differences ?? [] });
    } catch (error) { setCompareError(error instanceof Error ? error.message : "The documents could not be compared."); }
    finally { setComparing(false); }
  };

  const busy = upload.phase === "uploading" || upload.phase === "processing";
  const selectedDocuments = documents.filter((document) => selected.includes(document.id));
  const missingSelected = selected.filter((id) => !documents.some((document) => document.id === id)).length;
  const toggle = (id: string, on: boolean) => { setSelected((current) => on ? [...current, id] : current.filter((item) => item !== id)); setComparison(null); };

  return <WorkspaceShell>
    <div className="space-y-6">
      {/* 1. Upload */}
      <section aria-labelledby="upload-heading">
        <h2 id="upload-heading" className="font-serif text-2xl font-semibold text-slate-950">Document Library</h2>
        <p className="mt-1 text-sm text-slate-700">Upload PDF, DOCX or TXT files (up to 4 MB). Each file is stored with its searchable text, so it stays here after a refresh or on your next visit in this browser.</p>
        <label
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => { event.preventDefault(); setDragging(false); void start(event.dataTransfer.files?.[0]); }}
          className={`mt-3 flex min-h-16 cursor-pointer items-center gap-3 rounded-lg border-2 border-dashed px-4 py-3 text-sm transition-colors ${dragging ? "border-emerald-600 bg-emerald-50" : "border-slate-300 bg-white hover:border-slate-400 hover:bg-slate-50"} ${busy ? "cursor-wait opacity-80" : ""}`}>
          <span className="min-w-0 flex-1">
            <span className="block font-medium text-slate-900">{busy ? "Upload in progress…" : "Drop a file here or choose one"}</span>
            <span className="block text-xs text-slate-600">PDF, DOCX or TXT · up to 4 MB</span>
          </span>
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-slate-300 bg-white text-slate-700"><ArrowUpFromLine size={16} aria-hidden="true" /></span>
          <input ref={inputRef} className="sr-only" type="file" accept={ACCEPT} disabled={busy} onChange={(event) => { void start(event.target.files?.[0]); event.currentTarget.value = ""; }} />
        </label>
        <div aria-live="polite" className="mt-2">
          {upload.phase === "uploading" && (
            <div role="status" className="text-xs text-slate-700">
              <p className="flex items-center gap-2"><Loader2 size={13} className="animate-spin" aria-hidden="true" />Uploading “{upload.name}”… {upload.percent}%</p>
              <div className="mt-1 h-1.5 w-full overflow-hidden rounded bg-slate-200"><div className="h-full bg-emerald-700 transition-all" style={{ width: `${upload.percent}%` }} /></div>
            </div>
          )}
          {upload.phase === "processing" && <p role="status" className="flex items-center gap-2 text-xs text-slate-700"><Loader2 size={13} className="animate-spin" aria-hidden="true" />Extracting text, building searchable passages and saving “{upload.name}”…</p>}
          {upload.phase === "saved" && <p role="status" className="flex items-center gap-2 text-xs text-emerald-800"><CheckCircle2 size={14} aria-hidden="true" />“{upload.name}” is saved ({number(upload.passages)} searchable passages).</p>}
          {upload.phase === "failed" && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" /><span className="min-w-0 flex-1">“{upload.name}” was not saved: {upload.message}</span>
              <button type="button" onClick={() => void start(upload.file)} className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-red-700 px-3 font-semibold text-white hover:bg-red-600"><RefreshCw size={12} aria-hidden="true" />Retry upload</button>
            </div>
          )}
        </div>
      </section>

      {/* 2. Saved documents */}
      <section aria-labelledby="saved-heading" className="rounded-xl border border-slate-300 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="saved-heading" className="text-base font-semibold text-slate-950">Saved Documents</h3>
            <p className="text-xs text-slate-600">Select documents to compare them or ask about them below.</p>
          </div>
          <button className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-slate-300 px-3 text-xs font-medium hover:bg-slate-50 disabled:opacity-50" disabled={loading} onClick={() => void refresh()} type="button"><RefreshCw size={13} className={loading ? "animate-spin" : ""} aria-hidden="true" />Refresh</button>
        </div>
        {loadError && !loading ? <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950" role="alert">{loadError}</p> : null}
        {loading && !documents.length ? <p className="mt-3 text-sm text-slate-600" role="status">Loading saved documents…</p> : documents.length ? (
          <ul className="mt-3 space-y-2">
            {documents.map((document) => {
              const checked = selected.includes(document.id);
              const facts = [
                document.fileType,
                document.file ? formatBytes(document.file.sizeBytes) : null,
                document.file?.pageCount != null ? `${document.file.pageCount} page${document.file.pageCount === 1 ? "" : "s"}` : null,
                document.wordCount ? `${number(document.wordCount)} words` : null,
                `${number(document.chunkCount)} passages`,
              ].filter(Boolean).join(" · ");
              return (
                <li key={document.id} className={`flex items-center gap-3 rounded-lg border px-3 py-2.5 ${checked ? "border-emerald-600 bg-emerald-50/60" : "border-slate-200"}`}>
                  <input id={`doc-${document.id}`} className="size-4 shrink-0 accent-emerald-800" aria-label={`Select ${document.name}`} checked={checked} onChange={(event) => toggle(document.id, event.target.checked)} type="checkbox" />
                  <label htmlFor={`doc-${document.id}`} className="min-w-0 flex-1 cursor-pointer">
                    <span className="flex items-center gap-1.5"><FileText size={14} className="shrink-0 text-slate-500" aria-hidden="true" /><span className="truncate text-sm font-semibold text-slate-900">{document.name}</span></span>
                    <span className="block text-xs text-slate-600">{facts}</span>
                    <span className={`mt-0.5 inline-flex items-center gap-1 text-[11px] ${document.chunkCount ? "text-emerald-800" : "text-amber-800"}`}>
                      {document.chunkCount ? <CheckCircle2 size={11} aria-hidden="true" /> : <AlertTriangle size={11} aria-hidden="true" />}
                      {document.chunkCount ? (document.file ? "Saved · original file stored" : "Saved · text only (uploaded before files were stored)") : "Saved without searchable passages"}
                      <span className="text-slate-500">· {formatDate(document.createdAt)}</span>
                    </span>
                  </label>
                  {document.file ? <a href={`/api/documents/${document.id}/file`} target="_blank" rel="noopener noreferrer" aria-label={`Open ${document.name}`} className="flex size-9 shrink-0 items-center justify-center rounded-md text-slate-600 hover:bg-slate-100"><ExternalLink size={15} aria-hidden="true" /></a> : null}
                  <button type="button" onClick={() => void remove(document)} disabled={deleting === document.id} aria-label={`Delete ${document.name}`} className="flex size-9 shrink-0 items-center justify-center rounded-md text-slate-500 hover:bg-red-50 hover:text-red-700 disabled:opacity-50">
                    {deleting === document.id ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <Trash2 size={15} aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        ) : loadError ? null : <p className="mt-3 rounded-md bg-slate-50 px-3 py-4 text-sm text-slate-700">No saved documents yet. Upload one above.</p>}
        {listNote ? <p className="mt-3 text-xs text-slate-700" role="status">{listNote}</p> : null}
        {resumeNote ? <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950" role="status">{resumeNote}</p> : null}
        {missingSelected ? <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950" role="status">{missingSelected} document{missingSelected === 1 ? "" : "s"} of this conversation {missingSelected === 1 ? "is" : "are"} no longer in your library; answers use the documents that remain.</p> : null}
      </section>

      {/* 3. Compare */}
      <section aria-labelledby="compare-heading" className="rounded-xl border border-slate-300 bg-white p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="compare-heading" className="text-base font-semibold text-slate-950">Compare Documents</h3>
            <p className="text-xs text-slate-600">Compares each document’s profile (size, pages, length, passages, upload date and what its opening says it is about), not the full contents.</p>
          </div>
          <button type="button" onClick={() => void compare()} disabled={comparing || selectedDocuments.length < 2} className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-slate-900 px-4 text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300">
            {comparing ? <Loader2 size={15} className="animate-spin" aria-hidden="true" /> : <GitCompareArrows size={15} aria-hidden="true" />}Compare
          </button>
        </div>
        {selectedDocuments.length < 2 && !comparison ? <p className="mt-3 text-xs text-slate-600">Select two to ten saved documents above.</p> : null}
        {compareError ? <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900" role="alert">{compareError}</p> : null}
        {comparison ? (
          <div className="mt-4" aria-live="polite">
            {comparison.profiles.length === 2 ? (
              <div className="flex flex-col sm:flex-row sm:items-stretch">
                <ProfileCard profile={comparison.profiles[0]} />
                <CompareDivider />
                <ProfileCard profile={comparison.profiles[1]} />
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {comparison.profiles.map((profile) => <div key={profile.id} className="rounded-lg border border-slate-200 p-3"><ProfileCard profile={profile} /></div>)}
              </div>
            )}
            {comparison.differences.length ? (
              <div className="mt-4 rounded-lg bg-slate-50 p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">How they differ</p>
                <ul className="mt-1.5 list-disc space-y-1 pl-5 text-xs leading-5 text-slate-800">{comparison.differences.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            ) : null}
            <p className="mt-2 text-[11px] text-slate-500">Based on stored metadata and the opening of each document{comparison.profiles.some((profile) => profile.partial) ? " (descriptions read from the beginning only)" : ""}. To compare specific content, ask about it in the chat below.</p>
          </div>
        ) : null}
      </section>

      {/* 4–5. Chat and feedback */}
      <section aria-label="Ask across saved documents" className="space-y-3">
        {selectedDocuments.length ? (
          <>
            <label className="flex items-start gap-2 rounded-lg border border-slate-300 bg-white p-3 text-xs leading-5 text-slate-700"><input className="mt-1 size-4 shrink-0 accent-emerald-800" checked={consentToOpenRouter} onChange={(event) => setConsentToOpenRouter(event.target.checked)} type="checkbox" /><span>I consent to send passages of the selected documents to OpenRouter Free to answer my questions. Do not enable this for sensitive documents unless you accept this third-party processing.</span></label>
            <DocumentChat key={resume?.historyId ?? "new"} title="What do you understand from these documents?" documents={selectedDocuments.map((document) => ({ id: document.id, name: document.name }))} consent={consentToOpenRouter} initial={resume ?? undefined} />
          </>
        ) : (
          <div className="rounded-xl border border-dashed border-slate-300 bg-white p-4 sm:p-5">
            <h3 className="text-base font-semibold text-slate-950">What do you understand from these documents?</h3>
            <p className="mt-1 text-sm text-slate-600">{loading ? "Loading…" : documents.length ? "Select one or more saved documents above to ask about them." : "Upload a document to start asking about it."}</p>
          </div>
        )}
      </section>
    </div>
  </WorkspaceShell>;
}
