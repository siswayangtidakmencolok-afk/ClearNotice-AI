"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AlertTriangle, ArrowRight, ArrowUp, Bot, FileText, Loader2, MessageSquareText, RefreshCw, User } from "lucide-react";
import { DOCUMENT_MODE, encodeBasis, type DocumentTurn, type StoredCitation } from "@/lib/history/document-conversation";

type Retrieval = { searched: number; matched: number; selected: number; documents: number; followUp: boolean; overview: boolean };
type Turn = DocumentTurn & { id: string; retrieval?: Retrieval; insufficientEvidence?: boolean; removedUnsupportedContacts?: number };
type AskResponse = { answer?: string; citations?: StoredCitation[]; insufficientEvidence?: boolean; provider?: string; modelId?: string; retrieval?: Retrieval; removedUnsupportedContacts?: number; error?: string };

const FOLLOW_UPS = ["Jelaskan lebih lengkap", "Berikan contoh", "Ringkas jawaban", "Apa yang harus saya lakukan selanjutnya?", "Cari bagian lain yang membahas hal ini", "Apa yang mungkin saya lewatkan?"];

/** An earlier turn as the model sees it: an answer carries the passages it quoted, so a follow-up keeps its sources. */
const historyTurn = (turn: DocumentTurn) => {
  const sources = turn.role === "assistant" && turn.citations.length
    ? `\n\nSumber yang dikutip: ${turn.citations.slice(0, 8).map((citation) => `“${citation.quote.slice(0, 300)}” (${citation.documentName ?? "dokumen"}${citation.pageNumber ? `, hlm. ${citation.pageNumber}` : ""})`).join("; ")}`
    : "";
  const content = turn.feedback ? `[Umpan balik untuk jawaban sebelumnya] ${turn.content}` : turn.content;
  return { role: turn.role, content: `${content.slice(0, 8_000 - sources.length)}${sources}`.slice(0, 8_000) };
};
const CLIENT_TIMEOUT_MS = 65_000;
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/**
 * Document-grounded chat over the selected documents. Every answer comes from /api/documents/ask (retrieved
 * passages, verified verbatim citations; unsupported links and contacts removed). Follow-ups send the
 * earlier turns, and the conversation (selected document IDs, citations) is saved in Activity History so it
 * can be reopened and continued.
 */
export function DocumentChat({ documents, consent, initial, onConsentMissing, title = "Ask the selected documents", continueIn = "assistant" }: {
  documents: Array<{ id: string; name: string }>;
  consent: boolean;
  initial?: { historyId: string; turns: DocumentTurn[] };
  onConsentMissing?: () => void;
  title?: string;
  /** Where "Continue in …" opens this saved conversation: the AI Assistant (from the Library) or back in the Library. */
  continueIn?: "assistant" | "library";
}) {
  const [turns, setTurns] = useState<Turn[]>(() => (initial?.turns ?? []).map((turn) => ({ ...turn, id: newId() })));
  const [draft, setDraft] = useState("");
  const [feedbackDraft, setFeedbackDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [failure, setFailure] = useState<{ question: string; feedback: boolean; message: string } | null>(null);
  const [historyNote, setHistoryNote] = useState("");
  const historyId = useRef<string | null>(initial?.historyId ?? null);
  const [savedId, setSavedId] = useState<string | null>(initial?.historyId ?? null);
  const inFlight = useRef(false);
  // Saves run one after another, so the first one creates the history entry and the rest append to it.
  const saving = useRef<Promise<void>>(Promise.resolve());
  const endRef = useRef<HTMLDivElement>(null);
  const documentIds = documents.map((document) => document.id);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "nearest" }); }, [turns, sending, failure]);
  useEffect(() => {
    if (!sending) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => { clearInterval(timer); setElapsed(0); };
  }, [sending]);

  /** Saves one message to Activity History; a failure is shown once and never blocks the answer. */
  const save = (turn: DocumentTurn, sequence: number, title: string) => {
    saving.current = saving.current.then(() => persist(turn, sequence, title));
  };
  const persist = async (turn: DocumentTurn, sequence: number, title: string) => {
    try {
      if (!historyId.current) {
        const created = await fetch("/api/history/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title: title.slice(0, 300) }) });
        if (!created.ok) throw new Error(String(created.status));
        historyId.current = (await created.json()).id;
        setSavedId(historyId.current);
      }
      const saved = await fetch("/api/history/conversations/messages", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: historyId.current, role: turn.role, content: turn.content, sequence, provider: turn.provider, mode: DOCUMENT_MODE, basis: encodeBasis(documentIds, turn.citations, turn.feedback) }),
      });
      if (!saved.ok) throw new Error(String(saved.status));
    } catch {
      setHistoryNote("This conversation could not be saved to Activity History; the answers are still shown.");
    }
  };

  /** Sends a question, a suggested follow-up, or (feedback = true) the user's feedback on the previous answer. */
  const send = async (raw: string, feedback = false) => {
    const question = raw.trim();
    if (!question || inFlight.current || !documentIds.length) return;
    if (!consent) { onConsentMissing?.(); setFailure({ question, feedback, message: "Consent to send the selected document passages to the AI provider is required first." }); return; }
    inFlight.current = true;
    setSending(true); setFailure(null);
    if (feedback) setFeedbackDraft(""); else setDraft("");
    const before = turns;
    const lastAnswer = [...before].reverse().find((turn) => turn.role === "assistant");
    const userTurn: Turn = { id: newId(), role: "user", content: question, citations: [], ...(feedback ? { feedback: true } : {}) };
    setTurns([...before, userTurn]);
    save(userTurn, before.length, question);
    try {
      const response = await fetch("/api/documents/ask", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, documentIds, consentToOpenRouter: true, feedback: feedback && Boolean(lastAnswer), citedChunkIds: (lastAnswer?.citations ?? []).slice(0, 40).map((citation) => citation.chunkId), history: before.slice(-10).map(historyTurn) }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
      });
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) throw new Error(`The server did not return an answer (HTTP ${response.status}). Please try again.`);
      const body = await response.json() as AskResponse;
      if (!response.ok || typeof body.answer !== "string") throw new Error(body.error || `The question could not be answered (HTTP ${response.status}).`);
      const answerTurn: Turn = { id: newId(), role: "assistant", content: body.answer, citations: body.citations ?? [], provider: body.provider, mode: DOCUMENT_MODE, retrieval: body.retrieval, insufficientEvidence: body.insufficientEvidence, removedUnsupportedContacts: body.removedUnsupportedContacts };
      setTurns([...before, userTurn, answerTurn]);
      save(answerTurn, before.length + 1, question);
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      setTurns(before);
      setFailure({ question, feedback, message: timedOut ? "The answer took too long. Please try again." : error instanceof Error ? error.message : "The question could not be answered." });
    } finally {
      setSending(false);
      inFlight.current = false;
    }
  };

  const onSubmit = (event: FormEvent) => { event.preventDefault(); void send(draft); };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(draft); }
  };

  return (
    <section aria-label="Document conversation" className="rounded-xl border border-slate-300 bg-white">
      <div className="border-b border-slate-200 p-4 sm:p-5">
        <h3 className="text-base font-semibold text-slate-950">{title}</h3>
        <p className="mt-1 text-xs text-slate-600">Answers use only passages retrieved from these documents, with verbatim citations. Missing information is reported as missing.</p>
        <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-600">Active context · {documents.length} document{documents.length === 1 ? "" : "s"}</p>
        <ul className="mt-1.5 flex flex-wrap gap-2" aria-label="Documents used as context">
          {documents.map((document) => (
            <li key={document.id} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-900">
              <FileText size={12} aria-hidden="true" /><span className="truncate">{document.name}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-4 p-4 sm:p-5" aria-live="polite">
        {!turns.length && !sending && !failure && <p className="text-sm text-slate-600">Ask about deadlines, eligibility, required documents, costs or anything else in the selected documents.</p>}
        {turns.map((turn) => (
          <article key={turn.id} className={`flex gap-3 ${turn.role === "user" ? "justify-end" : ""}`}>
            {turn.role === "assistant" && <Bot size={18} className="mt-1 shrink-0 text-emerald-800" aria-hidden="true" />}
            <div className={`max-w-[88%] rounded-lg px-4 py-3 text-sm leading-relaxed ${turn.role === "user" ? "bg-slate-900 text-white" : turn.insufficientEvidence ? "border border-amber-200 bg-amber-50 text-slate-900" : "border border-slate-200 bg-slate-50 text-slate-900"}`}>
              {turn.feedback && <p className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-300"><MessageSquareText size={11} aria-hidden="true" />Feedback</p>}
              <p className="whitespace-pre-wrap break-words">{turn.content}</p>
              {turn.role === "assistant" && (
                <>
                  <p className="mt-2 font-mono text-[10px] text-slate-500">
                    Document-grounded{turn.provider ? ` · ${turn.provider}` : ""}{turn.insufficientEvidence ? " · not found in the documents" : ""}
                    {turn.retrieval ? ` · searched ${turn.retrieval.searched} passages in ${turn.retrieval.documents} document${turn.retrieval.documents === 1 ? "" : "s"}, used ${turn.retrieval.selected}` : ""}
                  </p>
                  {turn.removedUnsupportedContacts ? <p className="mt-1 text-[11px] text-amber-800">{turn.removedUnsupportedContacts} link or contact detail not written in the documents was removed.</p> : null}
                  {turn.citations.length ? (
                    <div className="mt-3 border-t border-slate-200 pt-2">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">Evidence</p>
                      <ul className="mt-1 space-y-1.5">
                        {turn.citations.map((citation, index) => (
                          <li key={`${citation.chunkId}-${index}`} className="text-xs leading-5 text-slate-800">
                            <q>{citation.quote}</q>
                            <span className="ml-1.5 text-[11px] text-slate-500">{citation.documentName ?? ""}{citation.pageNumber ? ` · p. ${citation.pageNumber}` : ""}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </>
              )}
            </div>
            {turn.role === "user" && <User size={18} className="mt-1 shrink-0 text-slate-500" aria-hidden="true" />}
          </article>
        ))}
        {sending && (
          <p className="flex items-center gap-2 text-sm text-slate-600" role="status">
            <Loader2 size={16} className="animate-spin text-emerald-800" aria-hidden="true" />
            Searching the documents and writing an answer… {elapsed > 0 && <span className="font-mono text-xs">{elapsed} s</span>}
          </p>
        )}
        {failure && (
          <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900" role="alert">
            <p className="flex items-start gap-2"><AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />{failure.message}</p>
            <button type="button" onClick={() => void send(failure.question, failure.feedback)} className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-md bg-red-700 px-3 text-xs font-semibold text-white hover:bg-red-600"><RefreshCw size={13} aria-hidden="true" />Retry</button>
          </div>
        )}
        {historyNote && <p className="text-xs text-amber-800" role="status">{historyNote}</p>}
        <div ref={endRef} />
      </div>

      <div className="space-y-3 border-t border-slate-200 p-4">
        {turns.some((turn) => turn.role === "assistant") && (
          <div>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-600">Suggested questions</p>
            <div className="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible">
              {FOLLOW_UPS.map((prompt) => (
                <button key={prompt} type="button" disabled={sending} onClick={() => void send(prompt)} className="min-h-9 shrink-0 rounded-full border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:border-emerald-600 hover:bg-emerald-50 disabled:opacity-50">{prompt}</button>
              ))}
            </div>
          </div>
        )}
        <form onSubmit={onSubmit}>
          <label htmlFor="document-chat-input" className="sr-only">Question about the selected documents</label>
          <div className="flex items-end gap-2">
            <textarea id="document-chat-input" value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={onKeyDown} maxLength={1000} rows={2} disabled={sending}
              placeholder="Tanyakan sesuatu tentang dokumen yang dipilih…"
              className="min-h-11 flex-1 resize-y rounded-md border border-slate-300 px-3 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100 sm:text-sm" />
            <button type="submit" aria-label="Send question" disabled={sending || !draft.trim()} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-slate-900 text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300">
              {sending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
            </button>
          </div>
        </form>
        {turns.some((turn) => turn.role === "assistant") && (
          <form onSubmit={(event) => { event.preventDefault(); void send(feedbackDraft, true); }} className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3">
            <label htmlFor="document-chat-feedback" className="flex items-center gap-1.5 text-xs font-semibold text-slate-800"><MessageSquareText size={14} aria-hidden="true" />Feedback for AI Assistant</label>
            <p className="mt-0.5 text-[11px] text-slate-600">Tell the assistant what was missing or unclear; it revises its last answer using the same documents and sources.</p>
            <div className="mt-2 flex items-end gap-2">
              <textarea id="document-chat-feedback" value={feedbackDraft} onChange={(event) => setFeedbackDraft(event.target.value)} maxLength={1000} rows={2} disabled={sending}
                onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(feedbackDraft, true); } }}
                placeholder="Contoh: “Jawaban ini terlalu singkat” atau “Tolong jelaskan dengan bahasa sederhana.”"
                className="min-h-11 flex-1 resize-y rounded-md border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100 sm:text-sm" />
              <button type="submit" disabled={sending || !feedbackDraft.trim()} className="min-h-11 shrink-0 rounded-md border border-slate-900 px-3 text-xs font-semibold text-slate-900 hover:bg-white disabled:cursor-not-allowed disabled:border-slate-300 disabled:text-slate-400">Send feedback</button>
            </div>
          </form>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>{savedId ? "Saved in Activity History" : turns.length ? "Saving to Activity History…" : "Conversations are saved in Activity History."}</span>
          {savedId ? (
            <Link className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-emerald-800 px-3 text-xs font-semibold text-white hover:bg-emerald-700" href={continueIn === "assistant" ? `/assistant?conversation=${savedId}` : `/documents?conversation=${savedId}`}>{continueIn === "assistant" ? "Continue in AI Assistant" : "Open in Document Library"}<ArrowRight size={13} aria-hidden="true" /></Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}
