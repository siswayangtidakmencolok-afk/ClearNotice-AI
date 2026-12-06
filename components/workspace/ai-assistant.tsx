"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AlertTriangle, ArrowUp, Bot, Lightbulb, Loader2, RefreshCw, RotateCcw, User } from "lucide-react";
import { WorkspaceShell } from "./workspace-shell";
import { DocumentChat } from "./document-chat";
import { documentConversationFrom, type DocumentTurn } from "@/lib/history/document-conversation";
import { readJsonResponse } from "@/lib/read-json-response";
import { useAnnouncement } from "./announcement-provider";
import {
  answerBasisLabel, buildChatRequestBody, buildInvestigation, describeChatFailure, requireAnswer,
  type AnswerBasis, type AnswerMode, type ChatAnswerPayload, type NoEvidenceReason,
} from "@/lib/assistant-client";

type Turn = { id: string; role: "user" | "assistant"; text: string; durationMs?: number; mode?: AnswerMode; provider?: string; basis?: AnswerBasis[]; noEvidenceReason?: NoEvidenceReason };
type Failure = { question: string; message: string; documentsOnly: boolean };

const STORAGE_KEY = "clearnotice_navigator_conversation_v1";
const MAX_QUESTION_CHARS = 4_000;
// The server stops itself at a 50 s deadline (Netlify cuts functions at 60 s); the client waits a
// little longer so it always receives the server's own answer or timeout error.
const CLIENT_TIMEOUT_MS = 65_000;

const suggestions = [
  { label: "Tanya umum", prompt: "Jelaskan apa itu machine learning dengan bahasa sederhana.", documents: false },
  { label: "Jelaskan dokumen", prompt: "Jelaskan isi utama dokumen ini secara ringkas dan terstruktur.", documents: true },
  { label: "Syarat kelayakan", prompt: "Apa saja syarat kelayakan atau persyaratan pendaftaran yang tertulis?", documents: true },
  { label: "Tenggat waktu", prompt: "Tanggal dan tenggat waktu apa saja yang disebutkan?", documents: true },
  { label: "Informasi belum jelas", prompt: "Informasi penting apa yang tidak ditemukan atau masih belum jelas?", documents: true },
  { label: "Biaya & manfaat", prompt: "Apa saja biaya dan manfaat yang disebutkan dalam dokumen?", documents: true },
];

/** Brainstorming: structured starting points; they fill the message box so the user can edit before sending. */
const brainstorms = [
  { label: "Memahami dokumen", prompt: "Bantu saya memahami dokumen ini: apa tujuannya, siapa sasarannya, dan istilah apa yang perlu saya pahami? Pisahkan yang tertulis di dokumen dari penjelasan umum." },
  { label: "Menyusun pertanyaan", prompt: "Saya punya pertanyaan berikut tentang peluang ini:\n- \n- \nKelompokkan dan urutkan berdasarkan prioritas, lalu tandai mana yang harus dijawab oleh dokumen resmi." },
  { label: "Merencanakan langkah", prompt: "Susun rencana langkah demi langkah untuk mendaftar, dimulai dari hari ini. Gunakan tenggat yang tertulis di dokumen saya, dan beri tanda jika suatu tanggal tidak disebutkan." },
  { label: "Cek kesiapan", prompt: "Buat daftar periksa kesiapan saya: syarat peserta, dokumen yang harus disiapkan, dan biaya. Tandai mana yang berasal dari dokumen dan mana yang saran umum." },
];

function newId() {
  return crypto.randomUUID();
}

function loadConversation(): { conversationId: string; turns: Turn[] } {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "null");
    if (saved && typeof saved.conversationId === "string" && Array.isArray(saved.turns)) return saved;
  } catch {
    // Storage unavailable or invalid: start fresh.
  }
  return { conversationId: newId(), turns: [] };
}

export function AiAssistant() {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [documentsOnly, setDocumentsOnly] = useState(false);
  // Active announcement analysis from the Workspace (summary fields only, never the document text).
  const { analysis, isDemo } = useAnnouncement();
  const investigation = buildInvestigation(analysis, isDemo);
  const inFlight = useRef(false);
  const generation = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  const dbConversationId = useRef<string | null>(null); // ID in the history database
  const hasSavedToHistory = useRef(false); // Whether we've created a DB entry for this conversation
  // A saved document conversation continued from Activity History or the Document Library.
  const [docResume, setDocResume] = useState<{ historyId: string; turns: DocumentTurn[]; documents: Array<{ id: string; name: string }> } | null>(null);
  const [docConsent, setDocConsent] = useState(false);
  const [resumeNote, setResumeNote] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const saved = loadConversation();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring per-tab state after hydration
    setConversationId(saved.conversationId);
    setTurns(saved.turns);
  }, []);

  // ?conversation=<id>: continue a saved conversation (document conversations keep their documents).
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("conversation");
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) return;
    let active = true;
    (async () => {
      try {
        const response = await fetch(`/api/history/conversations/${id}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const detail = await response.json() as { id: string; messages: Array<{ role: "user" | "assistant"; content: string; mode?: string; basis?: string[]; provider?: string; durationMs?: number | null }> };
        const conversation = documentConversationFrom(detail.messages);
        if (!active) return;
        if (conversation.isDocument) {
          const listed = await fetch("/api/documents", { cache: "no-store" }).then((res) => (res.ok ? res.json() : { documents: [] })).catch(() => ({ documents: [] })) as { documents?: Array<{ id: string; name: string }> };
          const documents = (listed.documents ?? []).filter((document) => conversation.documentIds.includes(document.id)).map((document) => ({ id: document.id, name: document.name }));
          if (!active) return;
          if (!documents.length) { setResumeNote("The documents of this conversation are no longer saved in this session, so it cannot continue with document evidence."); return; }
          setDocResume({ historyId: detail.id, turns: conversation.turns, documents });
        } else {
          setTurns(detail.messages.map((message) => ({ id: newId(), role: message.role, text: message.content, provider: message.provider || undefined, durationMs: message.durationMs ?? undefined, mode: (message.mode || undefined) as AnswerMode | undefined })));
          dbConversationId.current = detail.id;
          hasSavedToHistory.current = true;
        }
      } catch {
        if (active) setResumeNote("The saved conversation could not be opened. It may have been deleted.");
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!conversationId) return;
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ conversationId, turns })); } catch { /* ignore */ }
  }, [conversationId, turns]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: "end" }); }, [turns, isSending, failure]);

  useEffect(() => {
    if (!isSending) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.round((Date.now() - started) / 1000)), 1000);
    return () => { clearInterval(timer); setElapsed(0); };
  }, [isSending]);

  const send = async (rawQuestion: string, history: Turn[], requireDocuments = documentsOnly) => {
    const question = rawQuestion.trim();
    if (!question || !conversationId || inFlight.current) return;
    inFlight.current = true;
    const run = generation.current;
    setFailure(null);
    setIsSending(true);
    setTurns([...history, { id: newId(), role: "user", text: question }]);
    setDraft("");

    // Create conversation in history database on first message
    if (!hasSavedToHistory.current) {
      try {
        const createRes = await fetch("/api/history/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: question.slice(0, 300) }),
        });
        if (createRes.ok) {
          const { id } = await createRes.json();
          dbConversationId.current = id;
          hasSavedToHistory.current = true;
        }
      } catch (err) {
        console.warn("[history] Failed to create conversation:", err);
      }
    }

    // Save user message
    if (dbConversationId.current) {
      try {
        await fetch("/api/history/conversations/messages", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: dbConversationId.current,
            role: "user",
            content: question,
            sequence: history.length * 2,
          }),
        });
      } catch (err) {
        console.warn("[history] Failed to save user message:", err);
      }
    }

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildChatRequestBody({ message: question, conversationId, history, requireDocuments, investigation })),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
      });
      const payload = await readJsonResponse<ChatAnswerPayload>(response, "The AI Assistant could not answer. Please retry.");
      const answer = requireAnswer(payload);
      if (run !== generation.current) return;
      setTurns((current) => [...current, { id: newId(), role: "assistant", text: answer, durationMs: payload.durationMs, mode: payload.mode, provider: payload.provider, basis: payload.basis, noEvidenceReason: payload.noEvidenceReason }]);

      // Save assistant message
      if (dbConversationId.current) {
        try {
          await fetch("/api/history/conversations/messages", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              conversationId: dbConversationId.current,
              role: "assistant",
              content: answer,
              sequence: history.length * 2 + 1,
              provider: payload.provider,
              mode: payload.mode,
              basis: payload.basis ?? [],
              durationMs: payload.durationMs,
            }),
          });
        } catch (err) {
          console.warn("[history] Failed to save assistant message:", err);
        }
      }
    } catch (error) {
      if (run !== generation.current) return;
      const message = describeChatFailure(error);
      // Drop the unanswered question from the transcript; it is offered for retry instead.
      setTurns(history);
      setFailure({ question, message, documentsOnly: requireDocuments });
    } finally {
      if (run === generation.current) setIsSending(false);
      inFlight.current = false;
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft, turns);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send(draft, turns);
    }
  };

  const clearConversation = () => {
    generation.current += 1;
    inFlight.current = false;
    setIsSending(false);
    setTurns([]);
    setFailure(null);
    setDraft("");
    setConversationId(newId());
    dbConversationId.current = null;
    hasSavedToHistory.current = false;
  };

  return (
    <WorkspaceShell>
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5">
        <section className="rounded-xl border border-slate-300 bg-white p-5 sm:p-7">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-blue-700">AI Assistant</p>
              <h2 className="mt-2 font-serif text-2xl font-semibold text-slate-950">ClearNotice Navigator</h2>
              <p className="mt-1 text-sm text-slate-600">Understand documents. Discover opportunities. Take action.</p>
            </div>
            <button
              type="button"
              onClick={clearConversation}
              disabled={!turns.length && !failure && !isSending}
              className="flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RotateCcw size={14} aria-hidden="true" />
              Clear conversation
            </button>
          </div>
          <p className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-relaxed text-slate-600">
            Ask anything, or ask about announcements and documents. When relevant evidence exists in the shared ClearNotice knowledge base (Astra DB) or your uploaded documents (Neon), the answer is grounded in it with citations; otherwise the assistant answers from general AI knowledge and says so. Questions and relevant excerpts are processed by an external AI provider after consent.{investigation ? ` Your active analysis (â€œ${investigation.subject}â€) is used as context when your question refers to it.` : ""} Verify important details against the original source.
          </p>
        </section>

        {resumeNote && <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-sm text-amber-950" role="status">{resumeNote}</p>}
        {docResume && (
          <div className="space-y-3">
            <p className="text-xs text-slate-600">Continuing a document conversation from Activity History. Answers here come only from the documents listed below.</p>
            <label className="flex items-start gap-2 rounded-lg border border-slate-300 bg-white p-3 text-xs leading-5 text-slate-700">
              <input type="checkbox" className="mt-1 size-4 shrink-0" checked={docConsent} onChange={(event) => setDocConsent(event.target.checked)} />
              <span>I consent to send the selected document passages to OpenRouter Free for analysis.</span>
            </label>
            <DocumentChat documents={docResume.documents} consent={docConsent} continueIn="library" initial={{ historyId: docResume.historyId, turns: docResume.turns }} />
          </div>
        )}

        <section aria-labelledby="brainstorming-title" className="rounded-xl border border-slate-300 bg-white p-5 sm:p-6">
          <h3 id="brainstorming-title" className="flex items-center gap-2 text-sm font-semibold text-slate-950"><Lightbulb size={16} className="text-amber-600" aria-hidden="true" />Brainstorming</h3>
          <p className="mt-1 text-xs text-slate-600">Get help understanding a document, organizing your questions, or planning next steps. Choose a starting point, edit it, then send. Each answer is labelled: grounded in your documents, or general AI knowledge.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            {brainstorms.map((item) => (
              <button key={item.label} type="button" disabled={isSending}
                onClick={() => { setDraft(item.prompt); setDocumentsOnly(false); composerRef.current?.focus(); }}
                className="min-h-9 rounded-lg border border-amber-300 bg-amber-50 px-3 text-xs font-medium text-amber-950 hover:bg-amber-100 disabled:opacity-50">
                {item.label}
              </button>
            ))}
          </div>
        </section>

        <section aria-label="Conversation" className="flex min-h-[22rem] flex-col rounded-xl border border-slate-300 bg-white">
          <div className="flex-1 space-y-4 p-5 sm:p-7" aria-live="polite">
            {!turns.length && !isSending && !failure && (
              <div>
                <p className="text-sm text-slate-600">Ask a question, or start with one of these:</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {suggestions.map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => void send(item.prompt, turns, item.documents)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:border-blue-400 hover:bg-blue-50"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {turns.map((turn) => (
              <article key={turn.id} className={`flex gap-3 ${turn.role === "user" ? "justify-end" : ""}`}>
                {turn.role === "assistant" && <Bot size={18} className="mt-1 shrink-0 text-blue-700" aria-hidden="true" />}
                <div className={`max-w-[85%] rounded-lg px-4 py-3 text-sm leading-relaxed ${turn.role === "user" ? "bg-slate-900 text-white" : turn.mode === "clarification" || turn.mode === "no_evidence" ? "border border-amber-200 bg-amber-50 text-slate-900" : "border border-slate-200 bg-slate-50 text-slate-900"}`}>
                  <span className="sr-only">{turn.role === "user" ? "You:" : "Navigator:"}</span>
                  <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                  {turn.role === "assistant" && (
                    <p className="mt-2 font-mono text-[10px] text-slate-500">
                      {answerBasisLabel(turn.mode, turn.provider, turn.basis, turn.noEvidenceReason)}{turn.durationMs !== undefined && <> Â· {Math.round(turn.durationMs / 1000)} s</>}
                    </p>
                  )}
                </div>
                {turn.role === "user" && <User size={18} className="mt-1 shrink-0 text-slate-500" aria-hidden="true" />}
              </article>
            ))}

            {isSending && (
              <div className="flex items-center gap-2 text-sm text-slate-600" role="status">
                <Loader2 size={16} className="animate-spin text-blue-700" aria-hidden="true" />
                Waiting for an answerâ€¦ {elapsed > 0 && <span className="font-mono text-xs">{elapsed} s</span>}
                {elapsed >= 30 && <span className="text-xs text-slate-500">(searching documents and generating an answer)</span>}
              </div>
            )}

            {failure && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900" role="alert">
                <div className="flex items-start gap-2">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <div>
                    <p>{failure.message}</p>
                    <p className="mt-1 text-xs text-red-800">Question: â€œ{failure.question}â€</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void send(failure.question, turns, failure.documentsOnly)}
                  className="mt-3 flex items-center gap-1.5 rounded-lg bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-600"
                >
                  <RefreshCw size={14} aria-hidden="true" />
                  Retry
                </button>
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form onSubmit={onSubmit} className="border-t border-slate-200 p-4">
            <label htmlFor="navigator-question" className="sr-only">Your question</label>
            <div className="flex items-end gap-2">
              <textarea
                ref={composerRef}
                id="navigator-question"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                maxLength={MAX_QUESTION_CHARS}
                rows={2}
                placeholder="Tanyakan apa saja, atau tanyakan tentang dokumen Andaâ€¦"
                disabled={isSending || !conversationId}
                className="min-h-11 flex-1 resize-y rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:bg-slate-100"
              />
              <button
                type="submit"
                aria-label="Send question"
                disabled={isSending || !draft.trim() || !conversationId}
                className="flex h-11 w-11 items-center justify-center rounded-lg bg-blue-600 text-white hover:bg-blue-500 disabled:cursor-not-allowed disabled:bg-slate-300"
              >
                {isSending ? <Loader2 size={18} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={18} aria-hidden="true" />}
              </button>
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <label className="flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={documentsOnly}
                  onChange={(event) => setDocumentsOnly(event.target.checked)}
                  disabled={isSending}
                  className="h-3.5 w-3.5 rounded border-slate-300"
                />
                Answer only from documents (no general AI knowledge)
              </label>
              <span>Enter to send Â· Shift+Enter for a new line</span>
            </div>
          </form>
        </section>
      </div>
    </WorkspaceShell>
  );
}
