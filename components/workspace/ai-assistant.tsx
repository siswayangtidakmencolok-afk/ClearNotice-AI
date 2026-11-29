"use client";

import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { AlertTriangle, ArrowUp, Bot, Loader2, RefreshCw, RotateCcw, User } from "lucide-react";
import { WorkspaceShell } from "./workspace-shell";
import { readJsonResponse } from "@/lib/read-json-response";

type Turn = { id: string; role: "user" | "assistant"; text: string; durationMs?: number };
type Failure = { question: string; message: string };

const STORAGE_KEY = "clearnotice_navigator_conversation_v1";
const MAX_QUESTION_CHARS = 4_000;
// The server allows long Langflow runs (provider fallback); the browser waits slightly longer.
const CLIENT_TIMEOUT_MS = 170_000;

const suggestions = [
  { label: "Jelaskan dokumen", prompt: "Jelaskan isi utama dokumen ini secara ringkas dan terstruktur." },
  { label: "Syarat kelayakan", prompt: "Apa saja syarat kelayakan atau persyaratan pendaftaran yang tertulis?" },
  { label: "Tenggat waktu", prompt: "Tanggal dan tenggat waktu apa saja yang disebutkan?" },
  { label: "Informasi belum jelas", prompt: "Informasi penting apa yang tidak ditemukan atau masih belum jelas?" },
  { label: "Biaya & manfaat", prompt: "Apa saja biaya dan manfaat yang disebutkan dalam dokumen?" },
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
  const inFlight = useRef(false);
  const generation = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = loadConversation();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring per-tab state after hydration
    setConversationId(saved.conversationId);
    setTurns(saved.turns);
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

  const send = async (rawQuestion: string, history: Turn[]) => {
    const question = rawQuestion.trim();
    if (!question || !conversationId || inFlight.current) return;
    inFlight.current = true;
    const run = generation.current;
    setFailure(null);
    setIsSending(true);
    setTurns([...history, { id: newId(), role: "user", text: question }]);
    setDraft("");
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: question,
          conversationId,
          history: history.slice(-12).map(({ role, text }) => ({ role, text })),
          consentToAI: true,
        }),
        signal: AbortSignal.timeout(CLIENT_TIMEOUT_MS),
      });
      const payload = await readJsonResponse<{ answer?: string; durationMs?: number }>(response, "The AI Assistant could not answer. Please retry.");
      if (!payload.answer?.trim()) throw new Error("The server response did not include an answer. Please retry.");
      if (run !== generation.current) return;
      setTurns((current) => [...current, { id: newId(), role: "assistant", text: payload.answer!.trim(), durationMs: payload.durationMs }]);
    } catch (error) {
      if (run !== generation.current) return;
      const message = error instanceof Error
        ? error.name === "TimeoutError" || error.name === "AbortError" ? "The AI Assistant took too long to answer. Please retry." : error.message
        : "The AI Assistant could not answer. Please retry.";
      // Drop the unanswered question from the transcript; it is offered for retry instead.
      setTurns(history);
      setFailure({ question, message });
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
            Answers come from the ClearNotice Langflow knowledge base (Astra DB). The document open in your workspace is not sent to the assistant. Your question is processed by external AI providers; verify important details against the official source.
          </p>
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
                      onClick={() => void send(item.prompt, turns)}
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
                <div className={`max-w-[85%] rounded-lg px-4 py-3 text-sm leading-relaxed ${turn.role === "user" ? "bg-slate-900 text-white" : "border border-slate-200 bg-slate-50 text-slate-900"}`}>
                  <span className="sr-only">{turn.role === "user" ? "You:" : "Navigator:"}</span>
                  <p className="whitespace-pre-wrap break-words">{turn.text}</p>
                  {turn.role === "assistant" && turn.durationMs !== undefined && (
                    <p className="mt-2 font-mono text-[10px] text-slate-500">Langflow · {Math.round(turn.durationMs / 1000)} s</p>
                  )}
                </div>
                {turn.role === "user" && <User size={18} className="mt-1 shrink-0 text-slate-500" aria-hidden="true" />}
              </article>
            ))}

            {isSending && (
              <div className="flex items-center gap-2 text-sm text-slate-600" role="status">
                <Loader2 size={16} className="animate-spin text-blue-700" aria-hidden="true" />
                Waiting for an answer… {elapsed > 0 && <span className="font-mono text-xs">{elapsed} s</span>}
                {elapsed >= 30 && <span className="text-xs text-slate-500">(the flow may be switching to a fallback provider)</span>}
              </div>
            )}

            {failure && (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-900" role="alert">
                <div className="flex items-start gap-2">
                  <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <div>
                    <p>{failure.message}</p>
                    <p className="mt-1 text-xs text-red-800">Question: “{failure.question}”</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void send(failure.question, turns)}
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
                id="navigator-question"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                maxLength={MAX_QUESTION_CHARS}
                rows={2}
                placeholder="Tanyakan sesuatu tentang dokumen…"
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
            <p className="mt-2 text-[11px] text-slate-500">Enter to send · Shift+Enter for a new line</p>
          </form>
        </section>
      </div>
    </WorkspaceShell>
  );
}
