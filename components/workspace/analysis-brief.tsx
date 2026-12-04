"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  FileText,
  CalendarDays,
  CheckCircle,
  AlertTriangle,
  Clock,
  Sparkles,
  Link2,
  ChevronDown,
  ShieldCheck,
  Check,
  ExternalLink,
  Users,
  Mail,
} from "lucide-react";
import { useAnnouncement } from "./announcement-provider";
import { EvidenceAuditDialog } from "./evidence-audit-dialog";
import { providerLabel, type EvidenceAnchor, type Finding } from "./types";

const STATUS_LABEL: Record<Finding["status"], { text: string; className: string }> = {
  supported: { text: "Supported by source", className: "text-emerald-800 bg-emerald-50 border-emerald-200" },
  "needs-verification": { text: "Needs verification", className: "text-amber-900 bg-amber-50 border-amber-200" },
  unknown: { text: "Not stated", className: "text-slate-600 bg-slate-100 border-slate-300" },
};

/** Citation chip + status label for one finding. Findings without a source anchor say so. */
function Citation({ finding, anchors, onOpen }: { finding: Finding; anchors: Map<string, EvidenceAnchor>; onOpen: (id: string) => void }) {
  const anchor = finding.evidenceId ? anchors.get(finding.evidenceId) : undefined;
  const status = STATUS_LABEL[finding.status];
  return (
    <span className="flex flex-wrap items-center gap-1.5 pt-1">
      {anchor ? (
        <button
          type="button"
          onClick={() => onOpen(anchor.id)}
          title={`“${anchor.quote}”`}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 hover:bg-blue-200 text-blue-900 font-mono text-[10px] font-bold cursor-pointer"
        >
          [{anchor.id}]
          <span className="font-normal">
            {anchor.page ? `p.${anchor.page} · ` : ""}¶{anchor.paragraph}
          </span>
        </button>
      ) : finding.status !== "unknown" ? (
        <span className="font-mono text-[10px] text-slate-500">No source citation</span>
      ) : null}
      <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded border ${status.className}`}>
        {finding.kind === "interpretation" && finding.status !== "unknown" ? "Interpretation · " : ""}
        {status.text}
      </span>
    </span>
  );
}

function NotStated({ children }: { children: ReactNode }) {
  return (
    <div className="p-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 text-slate-600 text-xs">
      <span className="font-mono text-[10px] uppercase tracking-wider text-slate-500 block mb-0.5">Not stated in the document</span>
      {children}
    </div>
  );
}

export function AnalysisBriefPage() {
  const router = useRouter();
  const {
    analysis,
    isDemo,
    setActiveEvidenceId,
    loadCanonicalDemo,
  } = useAnnouncement();

  const [auditOpen, setAuditOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);

  if (!analysis) {
    return (
      <div className="bg-white border border-slate-300 rounded-xl p-8 max-w-xl mx-auto text-center space-y-5 my-12 shadow-sm">
        <div className="w-12 h-12 rounded-lg bg-blue-50 text-blue-700 flex items-center justify-center mx-auto border border-blue-200">
          <CalendarDays size={24} />
        </div>
        <h2 className="font-serif font-bold text-xl text-slate-900">No Brief Prepared Yet</h2>
        <p className="text-xs text-slate-600 leading-relaxed">
          Input an announcement in the workspace or load the canonical demonstration notice to generate a comprehensive analysis brief.
        </p>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={loadCanonicalDemo}
            className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold transition-colors cursor-pointer"
          >
            Load Canonical NSIG Brief
          </button>
          <Link
            href="/"
            className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-xs font-medium transition-colors"
          >
            Go to Workspace
          </Link>
        </div>
      </div>
    );
  }

  const navigateToEvidence = (id: string) => {
    setActiveEvidenceId(id);
    router.push("/source-document");
  };

  const anchors = new Map(analysis.evidence.map((anchor) => [anchor.id, anchor]));
  const cite = (finding: Finding) => <Citation finding={finding} anchors={anchors} onOpen={navigateToEvidence} />;
  // Placeholder findings ("not found in the supplied source") are rendered as explicit not-stated states.
  const stated = (items: Finding[] | undefined) => (items ?? []).filter((item) => item.status !== "unknown");
  const missingDetail = (items: Finding[] | undefined, fallback: string) =>
    (items ?? []).find((item) => item.status === "unknown")?.detail ?? fallback;

  const findingCards = (items: Finding[]) => items.map((item) => (
    <div key={item.id} className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
      <span className="font-semibold text-slate-900 block">{item.label}</span>
      <p className="text-slate-600 leading-relaxed">{item.detail}</p>
      {cite(item)}
    </div>
  ));

  const providerName = analysis.provider && analysis.provider !== "local-demo" ? providerLabel(analysis.provider) : undefined;
  const dates = stated(analysis.importantDates);
  const hasExactDeadline = dates.some((date) => date.precision === "exact" && /deadline|closing|close|due|batas|tenggat|penutupan|submission/i.test(date.label));
  const eligibility = stated(analysis.eligibility);
  const teamRequirements = stated(analysis.teamRequirements);
  const requirements = stated(analysis.requirements);
  const benefits = stated(analysis.benefits);
  const costs = stated(analysis.costsAndFees);
  const submissionSteps = stated(analysis.submissionSteps);
  const actionItems = stated(analysis.actionItems);
  const nextSteps = stated(analysis.nextSteps);
  const contacts = analysis.contacts ?? [];
  // Models sometimes write the not-stated phrase into a free-text field; that is an empty state, not a value.
  const statedText = (value: string | undefined) => {
    const text = value?.trim();
    return text && !/^not stated in the source\.?$/i.test(text) ? text : undefined;
  };
  const audience = statedText(analysis.overview?.audience);
  const category = statedText(analysis.overview?.category);
  const summary = statedText(analysis.overview?.summary);
  const organizer = analysis.overview?.organizer;
  const location = analysis.overview?.location;
  const quality = analysis.quality;
  const coverage = analysis.coverage;
  const conflicts = analysis.conflicts ?? [];
  const failedParts = coverage?.failedParts ?? [];

  const sections = [
    { id: "sec-profile", label: "Announcement Profile" },
    { id: "sec-executive", label: "1. Executive Summary" },
    { id: "sec-dates", label: "2. Important Dates" },
    { id: "sec-eligibility", label: "3. Eligibility Criteria" },
    { id: "sec-requirements", label: "4. Required Documents" },
    { id: "sec-costs", label: "5. Costs & Allocation" },
    { id: "sec-actions", label: "6. Operational Action Plan" },
    { id: "sec-unknowns", label: "7. Warnings & Unknowns" },
  ];

  return (
    <div className="space-y-6 max-w-6xl mx-auto w-full pb-16">
      {/* ========================================================================= */}
      {/* 1. TOP META STRIP / AUDIT STATUS (From Stitch analysis-brief.html)        */}
      {/* ========================================================================= */}
      <div className="bg-white border border-slate-200 p-4 sm:p-5 rounded-xl shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-blue-50 text-blue-900 border border-blue-200 font-mono text-[11px] font-semibold uppercase tracking-wider">
              <ShieldCheck size={13} className="text-blue-700" />
              <span>AI-assisted analysis · verify with the issuer</span>
            </span>
            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-mono text-[11px] font-semibold uppercase tracking-wider ${analysis.fallbackFrom ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-emerald-50 text-emerald-900 border-emerald-200"}`}>
              <CheckCircle size={13} className={analysis.fallbackFrom ? "text-amber-700" : "text-emerald-700"} />
              <span>
                {providerName
                  ? `${providerName}${analysis.fallbackFrom ? " fallback" : " analysis"}${analysis.modelId ? ` (${analysis.modelId})` : ""}`
                  : "Demo sample (simulated analysis)"}
              </span>
            </span>
            {coverage && coverage.mode === "parts" && (
              <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-mono text-[11px] font-semibold uppercase tracking-wider ${failedParts.length ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-slate-50 text-slate-700 border-slate-200"}`}>
                {coverage.analyzedParagraphs}/{coverage.totalParagraphs} paragraphs · {coverage.parts} parts · {coverage.providers.map(providerLabel).join(", ")}
              </span>
            )}
            {quality && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border font-mono text-[11px] font-semibold uppercase tracking-wider ${quality.status === "partial" ? "bg-amber-50 text-amber-900 border-amber-200" : "bg-slate-50 text-slate-700 border-slate-200"}`}
              >
                {quality.verifiedFindings} cited finding{quality.verifiedFindings === 1 ? "" : "s"}
                {quality.status === "partial" ? ` · ${quality.omittedFindings} omitted` : ""}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500">
            {isDemo && (
              <>
                <span className="px-2 py-1 bg-slate-100 rounded text-slate-700">
                  SHA-256: 8f4e2...90a1
                </span>
                <span className="hidden sm:inline px-2 py-1 bg-slate-100 rounded text-slate-700">
                  Ingested: 15-Apr-2026 09:30 WIB
                </span>
              </>
            )}
          </div>
        </div>

        {quality?.status === "partial" && (
          <div className="flex items-start gap-2 p-3 rounded-lg border border-amber-300 bg-amber-50 text-amber-950 text-xs">
            <AlertTriangle size={14} className="text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1 leading-relaxed">
              <p><strong>Partial result.</strong> Everything shown below is linked to the source, but not everything in the document is covered:</p>
              <ul className="list-disc pl-4 space-y-0.5">
                {failedParts.map((part) => (
                  <li key={part.index}>
                    Paragraphs {part.firstParagraph === part.lastParagraph ? part.firstParagraph : `${part.firstParagraph}-${part.lastParagraph}`} were not analysed: {part.reason}
                  </li>
                ))}
                {quality.omittedFindings > 0 && (
                  <li>{quality.omittedFindings} item{quality.omittedFindings === 1 ? " was" : "s were"} omitted because the quoted text or contact detail was not found in the document.</li>
                )}
                {coverage?.overLimitItems ? <li>{coverage.overLimitItems} further item(s) exceeded the per-section limit and are not shown.</li> : null}
              </ul>
            </div>
          </div>
        )}

        {/* Title and Controls Row */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-1 border-t border-slate-100">
          <div>
            <h1 className="font-serif font-bold text-2xl sm:text-3xl text-slate-900 tracking-tight">
              Analysis Brief
            </h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              Understand the requirements, deadlines, and decisions that matter. Every cited item links to its paragraph in the uploaded document.
            </p>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {/* Jump Menu Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setJumpOpen(!jumpOpen)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium transition-colors cursor-pointer"
              >
                <span>Jump to Section</span>
                <ChevronDown size={14} />
              </button>
              {jumpOpen && (
                <div className="absolute right-0 mt-1 w-56 rounded-lg bg-white border border-slate-200 shadow-lg z-30 py-1 text-xs">
                  {sections.map((s) => (
                    <a
                      key={s.id}
                      href={`#${s.id}`}
                      onClick={() => setJumpOpen(false)}
                      className="block px-3 py-2 text-slate-700 hover:bg-slate-50 hover:text-slate-950 font-medium"
                    >
                      {s.label}
                    </a>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setAuditOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-medium transition-colors cursor-pointer"
            >
              <Sparkles size={14} className="text-blue-600" />
              <span>Audit Trail</span>
            </button>

            <Link
              href="/source-document"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold transition-colors shadow-xs"
            >
              <FileText size={14} />
              <span>Compare with Source</span>
            </Link>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 2. MAIN REPORT CANVAS & EVIDENCE RAIL (2-Column Grid)                     */}
      {/* ========================================================================= */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Main Content (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          {/* SECTION: ANNOUNCEMENT PROFILE */}
          <section id="sec-profile" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-2">
                <CheckCircle size={15} className="text-blue-600" />
                <span>Announcement Profile</span>
              </span>
              {category && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300 font-semibold uppercase">
                  {category}
                </span>
              )}
            </div>
            <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                  Announcement Type
                </span>
                <span className="font-semibold text-slate-900 text-sm block">
                  {analysis.announcementType?.detail || (isDemo ? "Statutory Circular / Public Competitive Grant" : "Not stated in the source.")}
                </span>
                {analysis.announcementType?.detail && cite(analysis.announcementType)}
              </div>
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                  Issuing Authority
                </span>
                <span className="font-medium text-slate-800 block">
                  {organizer?.detail || (isDemo ? "Directorate General of Higher Education (MoECRT Indonesia)" : "Not stated in the source.")}
                </span>
                {organizer && cite(organizer)}
              </div>
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                  Intended Audience
                </span>
                <span className="text-slate-800 block">{audience || "Not stated in the source."}</span>
              </div>
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                  Location
                </span>
                <span className="text-slate-800 block">{location?.detail || "Not stated in the source."}</span>
                {location && cite(location)}
              </div>
              {isDemo && (
                <>
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                      Canonical Reference
                    </span>
                    <div className="flex items-center gap-1.5 text-blue-600">
                      <a href="https://moecrt.go.id/nsig-2026" target="_blank" rel="noreferrer" className="underline truncate max-w-[200px]">
                        https://moecrt.go.id/nsig-2026
                      </a>
                      <ExternalLink size={12} />
                    </div>
                  </div>
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 block mb-1">
                      Ingestion Timeline
                    </span>
                    <span className="text-slate-700">
                      Published: <strong>April 15, 2026</strong> • Ingested: 15-Apr-2026
                    </span>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* SECTION 1: EXECUTIVE SUMMARY */}
          <section id="sec-executive" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center gap-2">
              <FileText size={15} className="text-blue-600" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                1. Executive Summary & Decision Framework
              </h2>
            </div>
            <div className="p-5 space-y-4">
              {summary ? (
                <div className="bg-[#fcfbf9] border-l-4 border-blue-600 p-4 rounded-r-lg border border-[#e8e5d8]">
                  <p className="font-serif text-sm leading-relaxed text-slate-800">{summary}</p>
                  <p className="font-mono text-[10px] text-slate-500 mt-2">AI summary of the document. Supporting claims are cited below.</p>
                </div>
              ) : (
                <NotStated>No summary was produced for this document.</NotStated>
              )}

              {analysis.translation?.needed && analysis.translation.summary && (
                <div className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5 text-xs">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-500">
                    Translation (source language: {analysis.translation.sourceLanguage})
                  </span>
                  <p className="text-slate-700 leading-relaxed">{analysis.translation.summary}</p>
                  {analysis.translation.keyPoints.length > 0 && (
                    <ul className="list-disc pl-4 text-slate-600 space-y-0.5">
                      {analysis.translation.keyPoints.map((point, i) => <li key={i}>{point}</li>)}
                    </ul>
                  )}
                </div>
              )}

              <div className="space-y-2 pt-2">
                <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Core Operative Claims
                </span>
                {stated(analysis.keyFacts).length > 0 ? (
                  <ul className="space-y-2 text-xs">
                    {stated(analysis.keyFacts).map((kf) => (
                      <li key={kf.id} className="flex items-start gap-2 text-slate-800 bg-slate-50 p-2.5 rounded border border-slate-200">
                        <Check size={14} className="text-emerald-600 shrink-0 mt-0.5" />
                        <div>
                          <span className="font-semibold block">{kf.label}</span>
                          <span className="text-slate-600 leading-relaxed">{kf.detail}</span>
                          {cite(kf)}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <NotStated>No main claims could be verified against the document text.</NotStated>
                )}
              </div>
            </div>
          </section>

          {/* SECTION 2: IMPORTANT DATES */}
          <section id="sec-dates" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-2">
                <Clock size={15} className="text-amber-600" />
                <span>2. Important Dates & Submission Timeline</span>
              </span>
              {hasExactDeadline && (
                <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-semibold">
                  STRICT CUTOFF
                </span>
              )}
            </div>
            <div className="p-5 space-y-3">
              {dates.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  {dates.map((date) => (
                    <div key={date.id} className="p-3 bg-slate-50 rounded-lg border border-slate-200 space-y-1">
                      <span className="text-[10px] font-mono uppercase text-slate-400 block font-semibold">
                        {date.label}
                      </span>
                      <span className="font-bold text-slate-900 block text-sm">{date.detail}</span>
                      {conflicts.some((conflict) => conflict.items.some((item) => item.findingId === date.id)) && (
                        <span className="text-[10px] font-mono text-rose-800 block">Conflicts with another statement — see section 7</span>
                      )}
                      {date.precision === "approximate" && (
                        <span className="text-[10px] font-mono text-amber-800 block">Approximate — no exact day stated</span>
                      )}
                      {cite(date)}
                    </div>
                  ))}
                </div>
              ) : (
                <NotStated>The document does not state any dates or deadlines.</NotStated>
              )}
            </div>
          </section>

          {/* SECTION 3: ELIGIBILITY CRITERIA */}
          <section id="sec-eligibility" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center gap-2">
              <CheckCircle size={15} className="text-emerald-600" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                3. Target Audience & Eligibility Criteria
              </h2>
            </div>
            <div className="p-5 space-y-2 text-xs">
              {eligibility.length > 0
                ? findingCards(eligibility)
                : <NotStated>{missingDetail(analysis.eligibility, "Eligibility criteria were not found in the document.")}</NotStated>}
              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 pt-2">
                <Users size={12} /> Team requirements
              </span>
              {teamRequirements.length > 0
                ? findingCards(teamRequirements)
                : <NotStated>No team size or composition rule is stated.</NotStated>}
            </div>
          </section>

          {/* SECTION 4: REQUIRED DOCUMENTS */}
          <section id="sec-requirements" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center gap-2">
              <FileText size={15} className="text-blue-600" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                4. Required Documents & Statutory Filings
              </h2>
            </div>
            <div className="p-5 space-y-2 text-xs">
              {requirements.length > 0
                ? findingCards(requirements)
                : <NotStated>{missingDetail(analysis.requirements, "Required documents were not found in the document.")}</NotStated>}
            </div>
          </section>

          {/* SECTION 5: COSTS AND ALLOCATION */}
          <section id="sec-costs" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center gap-2">
              <Sparkles size={15} className="text-emerald-600" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                5. Capital Allocation & Funding Ceilings
              </h2>
            </div>
            <div className="p-5 space-y-2 text-xs">
              {benefits.length > 0 && (
                <>
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400 block">Funding & benefits</span>
                  {findingCards(benefits)}
                </>
              )}
              {costs.length > 0 && (
                <>
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400 block pt-1">Costs, fees & restrictions</span>
                  {findingCards(costs)}
                </>
              )}
              {benefits.length === 0 && costs.length === 0 && (
                <NotStated>{missingDetail(analysis.costsAndFees, "Funding amounts, fees and spending restrictions were not found in the document.")}</NotStated>
              )}
            </div>
          </section>

          {/* SECTION 6: OPERATIONAL ACTION PLAN */}
          <section id="sec-actions" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center justify-between">
              <span className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                6. Operational Action Plan (Prioritized Dossier)
              </span>
              <span className="text-[10px] font-mono text-blue-700 font-bold">EXECUTION CHECKLIST</span>
            </div>
            <div className="p-5 space-y-2.5 text-xs">
              {[
                { title: "Submission procedure (in document order)", items: submissionSteps },
                { title: "Actions required by the document", items: actionItems },
                { title: "Suggested next steps", items: nextSteps },
              ].filter((group) => group.items.length > 0).map((group) => (
                <div key={group.title} className="space-y-2">
                  <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400 block">{group.title}</span>
                  {group.items.map((step, i) => (
                    <div key={step.id} className="flex items-start gap-3 p-3 bg-slate-50 rounded-lg border border-slate-200">
                      <span className="w-5 h-5 rounded bg-blue-600 text-white font-mono font-bold flex items-center justify-center text-[10px] shrink-0 mt-0.5">
                        {i + 1}
                      </span>
                      <div>
                        <span className="font-semibold text-slate-900 block">{step.label}</span>
                        <p className="text-slate-600 leading-relaxed">{step.detail}</p>
                        {cite(step)}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
              {submissionSteps.length + actionItems.length + nextSteps.length === 0 && (
                <NotStated>{missingDetail(analysis.actionItems, "The document does not describe a submission procedure or required actions.")}</NotStated>
              )}

              <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5 pt-2">
                <Mail size={12} /> Contacts & submission channels
              </span>
              {contacts.length > 0 ? (
                <ul className="space-y-1.5">
                  {contacts.map((contact) => {
                    const anchor = contact.evidenceId ? anchors.get(contact.evidenceId) : undefined;
                    return (
                      <li key={contact.id} className="flex flex-wrap items-center gap-2 p-2.5 bg-slate-50 rounded border border-slate-200">
                        <span className="font-semibold text-slate-900">{contact.label}:</span>
                        <span className="font-mono text-slate-700 break-all">{contact.value}</span>
                        {anchor && (
                          <button
                            type="button"
                            onClick={() => navigateToEvidence(anchor.id)}
                            className="px-1.5 py-0.5 rounded bg-blue-100 hover:bg-blue-200 text-blue-900 font-mono text-[10px] font-bold cursor-pointer"
                          >
                            [{anchor.id}]
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <NotStated>No contact address, link or phone number is written in the document.</NotStated>
              )}
            </div>
          </section>

          {/* SECTION 7: WARNINGS & UNKNOWNS */}
          <section id="sec-unknowns" className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-xs">
            <div className="bg-slate-50 border-b border-slate-200 px-5 py-3 flex items-center gap-2">
              <AlertTriangle size={15} className="text-amber-600" />
              <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800">
                7. Warnings, Risk Traps & Unknowns
              </h2>
            </div>
            <div className="p-5 space-y-3 text-xs">
              {conflicts.map((conflict) => (
                <div key={conflict.topic} className="p-3 bg-rose-50 border border-rose-300 rounded-lg text-rose-950 space-y-1.5">
                  <span className="font-bold flex items-center gap-1.5 text-rose-900">
                    <AlertTriangle size={13} className="text-rose-700" />
                    <span>Conflicting statements: {conflict.topic}</span>
                  </span>
                  <p className="leading-relaxed">The document states different values in different places. Check with the issuer which one applies.</p>
                  <ul className="space-y-1">
                    {conflict.items.map((item) => {
                      const anchor = anchors.get(item.evidenceId);
                      return (
                        <li key={item.findingId} className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold">{item.detail}</span>
                          {anchor && (
                            <button
                              type="button"
                              onClick={() => navigateToEvidence(anchor.id)}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-100 hover:bg-blue-200 text-blue-900 font-mono text-[10px] font-bold cursor-pointer"
                            >
                              [{anchor.id}] <span className="font-normal">{anchor.page ? `p.${anchor.page} · ` : ""}¶{anchor.paragraph}</span>
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}

              {analysis.warnings.map((warn) => (
                <div key={warn.id} className="p-3 bg-amber-50 border border-amber-300 rounded-lg text-amber-950 space-y-1">
                  <span className="font-bold block flex items-center gap-1.5 text-amber-900">
                    <AlertTriangle size={13} className="text-amber-700" />
                    <span>{warn.label}</span>
                  </span>
                  <p className="leading-relaxed">{warn.detail}</p>
                  {cite(warn)}
                </div>
              ))}

              {analysis.unknowns.map((unk) => (
                <div key={unk.id} className="p-3 bg-slate-100 border border-slate-300 rounded-lg text-slate-800 space-y-1">
                  <span className="font-bold block flex items-center gap-1.5 text-slate-700 font-mono text-[11px] uppercase">
                    <Clock size={13} />
                    <span>Missing Information: {unk.label}</span>
                  </span>
                  <p className="leading-relaxed text-slate-600">{unk.detail}</p>
                </div>
              ))}

              {analysis.warnings.length === 0 && analysis.unknowns.length === 0 && conflicts.length === 0 && (
                <NotStated>No risks or missing information were identified.</NotStated>
              )}
            </div>
          </section>
        </div>

        {/* Right Rail: Evidence Anchors Rail (4 cols) */}
        <aside className="lg:col-span-4 space-y-4 sticky top-20">
          <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
              <h3 className="font-mono text-xs font-bold uppercase tracking-wider text-slate-800 flex items-center gap-2">
                <Link2 size={14} className="text-blue-600" />
                <span>Source Citations ({analysis.evidence.length})</span>
              </h3>
              <Link
                href="/evidence-ledger"
                className="text-[11px] font-mono text-blue-600 hover:underline font-semibold"
              >
                All Records →
              </Link>
            </div>

            <div className="space-y-2.5 max-h-[calc(100vh-220px)] overflow-y-auto pr-1">
              {analysis.evidence.length === 0 && (
                <p className="text-xs text-slate-500">No statement could be linked to the document text.</p>
              )}
              {analysis.evidence.map((anchor) => (
                <div
                  key={anchor.id}
                  onClick={() => navigateToEvidence(anchor.id)}
                  className="p-3 rounded-lg border border-slate-200 hover:border-blue-400 bg-slate-50 hover:bg-blue-50/50 transition-all cursor-pointer space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between text-[10px] font-mono">
                    <span className="px-1.5 py-0.2 rounded bg-blue-600 text-white font-bold">
                      [{anchor.id}]
                    </span>
                    <span className="text-slate-500">
                      {anchor.page ? `Page ${anchor.page} · ` : ""}Paragraph {anchor.paragraph}
                    </span>
                  </div>
                  <blockquote className="font-serif italic text-slate-700 line-clamp-3 leading-snug">
                    “{anchor.quote}”
                  </blockquote>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>

      {/* Audit Drawer Modal */}
      <EvidenceAuditDialog open={auditOpen} onOpenChange={setAuditOpen} />
    </div>
  );
}
