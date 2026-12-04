"use client";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, AlertTriangle, Loader2, RefreshCw, ChevronDown } from "lucide-react";
import { ActivityItem, AnalysisItem, ConversationItem, AnalysisDetailView, ConversationDetailView, EmptyState, type AnalysisEntry, type ConversationEntry, type ActivityEntry, type AnalysisDetail, type ConversationDetail } from "./activity-history-items";
type Tab = "all" | "analyses" | "conversations";
type DV = { kind: "analysis"; data: AnalysisDetail } | { kind: "conversation"; data: ConversationDetail } | null;
const PAGE_SIZE = 20;
/** One history list: the items and whether another page exists. */
type Page<T> = { items: T[]; more: boolean };
const EMPTY_PAGE = { items: [], more: false };
export function ActivityHistory() {
  const [tab, setTab] = useState<Tab>("all");
  const [analyses, setAnalyses] = useState<Page<AnalysisEntry>>(EMPTY_PAGE);
  const [conversations, setConversations] = useState<Page<ConversationEntry>>(EMPTY_PAGE);
  const [activities, setActivities] = useState<Page<ActivityEntry>>(EMPTY_PAGE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [moreLoading, setMoreLoading] = useState<Tab | null>(null);
  const [detail, setDetail] = useState<DV>(null);
  const [dl, setDl] = useState(false);

  /** Reads one list. A failed request is reported, never rendered as an empty history. */
  const readList = async <T,>(url: string, label: string, problems: string[]): Promise<Page<T>> => {
    try {
      const response = await fetch(url);
      if (!response.ok) { problems.push(`${label} (HTTP ${response.status})`); return EMPTY_PAGE; }
      const body = await response.json();
      if (!Array.isArray(body.items)) { problems.push(`${label} (unexpected response)`); return EMPTY_PAGE; }
      return { items: body.items as T[], more: body.items.length >= PAGE_SIZE };
    } catch {
      problems.push(`${label} (network error)`);
      return EMPTY_PAGE;
    }
  };

  const fetchData = useCallback(async () => {
    setLoading(true); setError(null); setActionError(null);
    const problems: string[] = [];
    const [a, c, act] = await Promise.all([
      readList<AnalysisEntry>(`/api/history/analyses?limit=${PAGE_SIZE}`, "analyses", problems),
      readList<ConversationEntry>(`/api/history/conversations?limit=${PAGE_SIZE}`, "conversations", problems),
      readList<ActivityEntry>("/api/history/activity?limit=30", "activity log", problems),
    ]);
    setAnalyses(a); setConversations(c); setActivities(act);
    setError(problems.length ? `Could not load ${problems.join(", ")}. An empty list below does not mean there is no history.` : null);
    setLoading(false);
  }, []);
  useEffect(() => { void fetchData(); }, [fetchData]);

  /** Appends the next page of one list; a failure is shown instead of silently stopping. */
  const loadMore = async (kind: "analyses" | "conversations") => {
    setMoreLoading(kind); setActionError(null);
    const problems: string[] = [];
    if (kind === "analyses") {
      const next = await readList<AnalysisEntry>(`/api/history/analyses?limit=${PAGE_SIZE}&offset=${analyses.items.length}`, kind, problems);
      setAnalyses((prev) => ({ items: [...prev.items, ...next.items], more: next.more }));
    } else {
      const next = await readList<ConversationEntry>(`/api/history/conversations?limit=${PAGE_SIZE}&offset=${conversations.items.length}`, kind, problems);
      setConversations((prev) => ({ items: [...prev.items, ...next.items], more: next.more }));
    }
    if (problems.length) setActionError(`Could not load more ${kind}: ${problems.join(", ")}.`);
    setMoreLoading(null);
  };

  const openA = async (id: string) => {
    setDl(true); setActionError(null);
    try {
      const response = await fetch(`/api/history/analyses/${id}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setDetail({ kind: "analysis", data: await response.json() });
    } catch { setActionError("Could not open that analysis. It may have been deleted."); }
    finally { setDl(false); }
  };
  const openC = async (id: string) => {
    setDl(true); setActionError(null);
    try {
      const response = await fetch(`/api/history/conversations/${id}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setDetail({ kind: "conversation", data: await response.json() });
    } catch { setActionError("Could not open that conversation. It may have been deleted."); }
    finally { setDl(false); }
  };
  /** Deletes after the server confirms; the item leaves the list only then. */
  const remove = async (kind: "analyses" | "conversations", id: string) => {
    setActionError(null);
    try {
      const response = await fetch(`/api/history/${kind}/${id}`, { method: "DELETE" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch {
      setActionError(`Could not delete that ${kind === "analyses" ? "analysis" : "conversation"}. Refresh and try again.`);
      return;
    }
    if (kind === "analyses") setAnalyses((prev) => ({ ...prev, items: prev.items.filter((item) => item.id !== id) }));
    else setConversations((prev) => ({ ...prev, items: prev.items.filter((item) => item.id !== id) }));
    if (detail && detail.data.id === id) setDetail(null);
  };
  const delA = (id: string) => void remove("analyses", id);
  const delC = (id: string) => void remove("conversations", id);
  if (detail) return (<div className="space-y-6"><button type="button" onClick={() => setDetail(null)} className="flex items-center gap-2 text-sm text-slate-600 hover:text-slate-900"><ArrowLeft size={16}/><span>Back</span></button>{dl && <Loader2 size={16} className="animate-spin text-slate-400"/>}{detail.kind === "analysis" ? <AnalysisDetailView data={detail.data}/> : <ConversationDetailView data={detail.data}/>}</div>);
  const tabs: [Tab, string][] = [["all", "All"], ["analyses", "Analyses"], ["conversations", "Conversations"]];
  const empty = !activities.items.length && !analyses.items.length && !conversations.items.length;
  const moreButton = (kind: "analyses" | "conversations", more: boolean) => more ? (<button type="button" onClick={() => void loadMore(kind)} disabled={moreLoading !== null} className="mt-2 flex items-center gap-1.5 px-3 py-1.5 rounded bg-white border border-slate-300 text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-50">{moreLoading === kind ? <Loader2 size={13} className="animate-spin"/> : <ChevronDown size={13}/>}<span>Load more</span></button>) : null;
  return (<div className="space-y-6">
    <div className="flex items-center justify-between gap-4"><div><h1 className="text-xl font-bold text-slate-900">Activity History</h1><p className="text-sm text-slate-500 mt-0.5">Past analyses, conversations, and activities</p></div><button type="button" onClick={() => void fetchData()} disabled={loading} className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium disabled:opacity-50"><RefreshCw size={13} className={loading ? "animate-spin" : ""}/><span>Refresh</span></button></div>
    <div className="flex gap-1 border-b border-slate-200">{tabs.map(([k, l]) => <button key={k} type="button" onClick={() => setTab(k)} className={`px-4 py-2 text-xs font-medium border-b-2 transition-colors ${tab === k ? "border-blue-600 text-blue-700" : "border-transparent text-slate-500 hover:text-slate-700"}`}>{l}</button>)}</div>
    {loading && <div className="flex justify-center py-12"><Loader2 size={24} className="animate-spin text-blue-600"/></div>}
    {!loading && error && <div className="flex items-center gap-3 p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800"><AlertTriangle size={18} className="shrink-0"/><span className="text-sm">{error}</span></div>}
    {!loading && actionError && <div className="flex items-center gap-3 p-4 rounded-lg bg-rose-50 border border-rose-200 text-rose-800"><AlertTriangle size={18} className="shrink-0"/><span className="text-sm">{actionError}</span></div>}
    {!loading && tab === "all" && (empty && !error ? <EmptyState/> : <div className="space-y-4">{activities.items.length > 0 && <><h2 className="text-xs font-mono uppercase tracking-wider text-slate-400 font-semibold mb-3">Recent Activity</h2><div className="space-y-2 mb-4">{activities.items.slice(0, 10).map((i) => <ActivityItem key={i.id} item={i}/>)}</div></>}{analyses.items.length > 0 && <><h2 className="text-xs font-mono uppercase tracking-wider text-slate-400 font-semibold mb-3">Recent Analyses</h2><div className="space-y-2 mb-4">{analyses.items.slice(0, 5).map((i) => <AnalysisItem key={i.id} item={i} onOpen={openA} onDelete={delA}/>)}</div></>}{conversations.items.length > 0 && <><h2 className="text-xs font-mono uppercase tracking-wider text-slate-400 font-semibold mb-3">Recent Conversations</h2><div className="space-y-2">{conversations.items.slice(0, 5).map((i) => <ConversationItem key={i.id} item={i} onOpen={openC} onDelete={delC}/>)}</div></>}</div>)}
    {!loading && tab === "analyses" && (analyses.items.length === 0 ? (error ? null : <EmptyState message="No analyses yet."/>) : <div className="space-y-2">{analyses.items.map((i) => <AnalysisItem key={i.id} item={i} onOpen={openA} onDelete={delA}/>)}{moreButton("analyses", analyses.more)}</div>)}
    {!loading && tab === "conversations" && (conversations.items.length === 0 ? (error ? null : <EmptyState message="No conversations yet."/>) : <div className="space-y-2">{conversations.items.map((i) => <ConversationItem key={i.id} item={i} onOpen={openC} onDelete={delC}/>)}{moreButton("conversations", conversations.more)}</div>)}
  </div>);
}
