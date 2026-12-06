"use client";

import Link from "next/link";
import { CalendarDays, Clock, FileText, MessageSquare, Trash2, ChevronRight, Bot, User } from "lucide-react";
import { decodeBasis, documentConversationFrom } from "@/lib/history/document-conversation";

export type AnalysisEntry = {
  id: string; title: string; summary: string; category: string; provider: string;
  modelId: string; sourceCharCount: number; qualityStatus: string;
  coverageParts: number; coverageFailedParts: number; createdAt: string;
};
export type ConversationEntry = { id: string; title: string; messageCount: number; lastMessageAt: string; createdAt: string };
export type ActivityEntry = { id: string; activityType: string; title: string; detail: string; referenceId: string | null; createdAt: string };
export type AnalysisDetail = AnalysisEntry & { sourceText: string; analysisJson: Record<string, unknown>; paragraphPages: Array<number | null> };
export type ConversationDetail = ConversationEntry & {
  messages: Array<{ id: string; role: "user" | "assistant"; content: string; sequence: number; provider: string; modelId: string; mode: string; basis?: string[]; durationMs: number | null; createdAt: string }>;
};

const ACT_LABELS: Record<string, string> = { analysis_completed: "Analysis completed", conversation_started: "Conversation started", document_compared: "Documents compared", document_uploaded: "Document uploaded" };

function fmtDate(iso: string) { try { return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); } catch { return iso; } }
function fmtRel(iso: string) {
  try { const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000); if (m < 1) return "just now"; if (m < 60) return `${m}m ago`; const h = Math.floor(m / 60); if (h < 24) return `${h}h ago`; const d = Math.floor(h / 24); if (d < 30) return `${d}d ago`; return fmtDate(iso); } catch { return iso; }
}

export function EmptyState({ message }: { message?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center mb-4"><Clock size={24} className="text-slate-400" /></div>
      <p className="text-sm text-slate-500 max-w-sm">{message ?? "No activity yet. Your analyses, conversations, and activities will appear here."}</p>
    </div>
  );
}

export function ActivityItem({ item }: { item: ActivityEntry }) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 rounded-lg bg-white border border-slate-200 text-sm">
      <div className="w-7 h-7 rounded-full bg-blue-50 flex items-center justify-center shrink-0"><CalendarDays size={14} className="text-blue-600" /></div>
      <div className="flex-1 min-w-0"><p className="text-slate-700 truncate">{ACT_LABELS[item.activityType] ?? item.activityType}</p><p className="text-xs text-slate-400 truncate">{item.title}</p></div>
      <span className="text-xs text-slate-400 shrink-0">{fmtRel(item.createdAt)}</span>
    </div>
  );
}

export function AnalysisItem({ item, onOpen, onDelete }: { item: AnalysisEntry; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-white border border-slate-200 hover:border-slate-300 transition-colors">
      <div className="w-8 h-8 rounded bg-emerald-50 flex items-center justify-center shrink-0"><FileText size={16} className="text-emerald-600" /></div>
      <button type="button" onClick={() => onOpen(item.id)} className="flex-1 min-w-0 text-left">
        <p className="text-sm font-medium text-slate-800 truncate">{item.title || "Untitled analysis"}</p>
        <p className="text-xs text-slate-500 truncate">{item.summary || item.category || `${item.sourceCharCount.toLocaleString()} characters`}</p>
      </button>
      <div className="flex items-center gap-2 shrink-0">
        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">{item.provider}</span>
        <span className="text-xs text-slate-400">{fmtRel(item.createdAt)}</span>
        <ChevronRight size={14} className="text-slate-300" />
        <button type="button" onClick={(e) => { e.stopPropagation(); onDelete(item.id); }} className="p-1 rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors" title="Delete"><Trash2 size={13} /></button>
      </div>
    </div>
  );
}

export function ConversationItem({ item, onOpen, onDelete }: { item: ConversationEntry; onOpen: (id: string) => void; onDelete: (id: string) => void }) {
  return (
    <div className="flex items-center gap-3 px-4 py-3 rounded-lg bg-white border border-slate-200 hover:border-slate-300 transition-colors">
      <div className="w-8 h-8 rounded bg-blue-50 flex items-center justify-center shrink-0"><MessageSquare size={16} className="text-blue-600" /></div>
      <button type="button" onClick={() => onOpen(item.id)} className="flex-1 min-w-0 text-left">
        <p className="text-sm font-medium text-slate-800 truncate">{item.title || "Untitled conversation"}</p>
        <p className="text-xs text-slate-500">{item.messageCount} message{item.messageCount !== 1 ? "s" : ""}</p>
      </button>
      <div className="flex items-center gap-2 shrink-0">
        <span className="text-xs text-slate-400">{fmtRel(item.lastMessageAt)}</span>
        <ChevronRight size={14} className="text-slate-300" />
        <button type="button" onClick={(e) => { e.stopPropagation(); onDelete(item.id); }} className="p-1 rounded hover:bg-red-50 text-slate-400 hover:text-red-500 transition-colors" title="Delete"><Trash2 size={13} /></button>
      </div>
    </div>
  );
}


export function AnalysisDetailView({ data }: { data: AnalysisDetail }) {
  const ov = (data.analysisJson as { overview?: { subject?: string; category?: string; summary?: string } })?.overview;
  return (
    <div className="space-y-6">
      <div className="p-6 rounded-xl bg-white border border-slate-200">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{data.title}</h2>
            <p className="text-sm text-slate-500 mt-1">{fmtDate(data.createdAt)}</p>
          </div>
          <span className="text-[10px] font-mono px-2 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">{data.qualityStatus}</span>
        </div>
        {data.summary && <p className="text-sm text-slate-600 mt-3">{data.summary}</p>}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          <div className="p-2 rounded bg-slate-50"><p className="text-[10px] text-slate-400 uppercase">Provider</p><p className="text-xs font-medium text-slate-700">{data.provider}</p></div>
          <div className="p-2 rounded bg-slate-50"><p className="text-[10px] text-slate-400 uppercase">Category</p><p className="text-xs font-medium text-slate-700">{data.category || "—"}</p></div>
          <div className="p-2 rounded bg-slate-50"><p className="text-[10px] text-slate-400 uppercase">Parts</p><p className="text-xs font-medium text-slate-700">{data.coverageParts}{data.coverageFailedParts > 0 ? ` (${data.coverageFailedParts} failed)` : ""}</p></div>
          <div className="p-2 rounded bg-slate-50"><p className="text-[10px] text-slate-400 uppercase">Source</p><p className="text-xs font-medium text-slate-700">{data.sourceCharCount.toLocaleString()} chars</p></div>
        </div>
      </div>
      {ov && (
        <div className="p-6 rounded-xl bg-white border border-slate-200">
          <h3 className="text-sm font-semibold text-slate-800 mb-3">Overview</h3>
          <dl className="space-y-2 text-sm">
            {ov.subject && <><dt className="text-slate-400 text-xs">Subject</dt><dd className="text-slate-700">{ov.subject}</dd></>}
            {ov.category && <><dt className="text-slate-400 text-xs">Category</dt><dd className="text-slate-700">{ov.category}</dd></>}
            {ov.summary && <><dt className="text-slate-400 text-xs">Summary</dt><dd className="text-slate-700">{ov.summary}</dd></>}
          </dl>
        </div>
      )}
    </div>
  );
}

export function ConversationDetailView({ data }: { data: ConversationDetail }) {
  // Document conversations continue in the Document Library with the same documents; others in the Assistant.
  const conversation = documentConversationFrom(data.messages);
  const continueHref = conversation.isDocument ? `/documents?conversation=${data.id}` : `/assistant?conversation=${data.id}`;
  return (
    <div className="space-y-4">
      <div className="p-4 rounded-xl bg-white border border-slate-200">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-900">{data.title}</h2>
            <p className="text-sm text-slate-500 mt-1">{data.messageCount} messages · {fmtDate(data.createdAt)}{conversation.isDocument ? ` · document-grounded · ${conversation.documentIds.length} document${conversation.documentIds.length === 1 ? "" : "s"}` : ""}</p>
          </div>
          <Link href={continueHref} className="inline-flex min-h-10 items-center rounded-md bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-500">Continue conversation</Link>
        </div>
      </div>
      <div className="space-y-3">
        {data.messages.map((msg) => (
          <div key={msg.id} className={`flex gap-3 ${msg.role === "user" ? "justify-end" : ""}`}>
            {msg.role === "assistant" && <div className="w-7 h-7 rounded-full bg-blue-100 flex items-center justify-center shrink-0"><Bot size={14} className="text-blue-700" /></div>}
            <div className={`max-w-[80%] p-3 rounded-xl text-sm ${msg.role === "user" ? "bg-blue-600 text-white" : "bg-white border border-slate-200 text-slate-700"}`}>
              <p className="whitespace-pre-wrap">{msg.content}</p>
              {msg.role === "assistant" && msg.provider && <p className="text-[10px] text-slate-400 mt-1">{msg.mode === "documents" ? "Document-grounded · " : ""}{msg.provider}{msg.durationMs ? ` · ${Math.round(msg.durationMs / 1000)}s` : ""}</p>}
              {msg.role === "assistant" && decodeBasis(msg.basis).citations.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-slate-200 pt-2">
                  {decodeBasis(msg.basis).citations.map((citation, index) => <li key={`${citation.chunkId}-${index}`} className="text-[11px] text-slate-600"><q>{citation.quote}</q>{citation.documentName ? ` · ${citation.documentName}` : ""}{citation.pageNumber ? ` · p. ${citation.pageNumber}` : ""}</li>)}
                </ul>
              )}
            </div>
            {msg.role === "user" && <div className="w-7 h-7 rounded-full bg-slate-200 flex items-center justify-center shrink-0"><User size={14} className="text-slate-600" /></div>}
          </div>
        ))}
      </div>
    </div>
  );
}
