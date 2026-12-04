import type { GeminiAnalysis } from "@/lib/analysis-schema";
import type { Finding, PrototypeAnalysis } from "@/components/workspace/types";

/**
 * Merges per-part analyses of one document into a single intermediate representation, which the
 * evidence mapper then validates against the whole document. Nothing here creates facts: values are
 * only taken from part results, deduplicated, and (for conflicts) flagged.
 */

const NOT_STATED = /^not stated in the source\.?$/i;
const norm = (value: string) => value.toLowerCase().normalize("NFKC").replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const stated = (value: string | undefined) => Boolean(value?.trim() && !NOT_STATED.test(value.trim()));

/**
 * Per-list limits for the merged document. The analysis schema's caps bound one model response; a
 * merged document of many parts legitimately has more items. Anything beyond these limits is counted
 * and reported (coverage.overLimitItems), never silently dropped.
 */
const LIST_CAPS = {
  keyFacts: 120, importantDates: 80, benefits: 80, contacts: 40, eligibility: 120, requirements: 120,
  teamRequirements: 60, submissionSteps: 80, costsAndFees: 80, actionItems: 120, warnings: 120,
} as const;
type ListKey = keyof typeof LIST_CAPS;

export type PartResult = { index: number; firstParagraph: number; lastParagraph: number; analysis: GeminiAnalysis };

export function mergePartAnalyses(parts: PartResult[]): { merged: GeminiAnalysis; overCap: number } {
  const ordered = [...parts].sort((a, b) => a.index - b.index);
  const analyses = ordered.map((part) => part.analysis);
  if (!analyses.length) throw new Error("No part results to merge.");
  const first = analyses[0];
  const pickText = (get: (a: GeminiAnalysis) => string) => analyses.map(get).find(stated) ?? get(first);
  const pickQuoted = (get: (a: GeminiAnalysis) => { label: string; detail: string; sourceQuote: string }) =>
    analyses.map(get).find((item) => stated(item.detail) && item.sourceQuote.trim()) ?? analyses.map(get).find((item) => stated(item.detail)) ?? get(first);

  let overCap = 0;
  const list = <K extends ListKey>(key: K, keyOf: (item: GeminiAnalysis[K][number]) => string[]) => {
    const seen = new Set<string>();
    const out: Array<GeminiAnalysis[K][number]> = [];
    for (const analysis of analyses) {
      for (const item of analysis[key] as Array<GeminiAnalysis[K][number]>) {
        const keys = keyOf(item).filter(Boolean);
        if (keys.some((k) => seen.has(k))) continue;
        keys.forEach((k) => seen.add(k));
        out.push(item);
      }
    }
    if (out.length > LIST_CAPS[key]) overCap += out.length - LIST_CAPS[key];
    return out.slice(0, LIST_CAPS[key]) as GeminiAnalysis[K];
  };
  // Duplicate = same label and detail, or the same label quoting the same source text.
  const quoted = (item: { label: string; detail: string; sourceQuote: string }) => [
    `${norm(item.label)}|${norm(item.detail)}`,
    item.sourceQuote ? `${norm(item.label)}|q:${norm(item.sourceQuote)}` : "",
  ];

  const translations = analyses.map((a) => a.translation);
  const keyPoints = [...new Set(translations.flatMap((t) => t.keyPoints).map((p) => p.trim()).filter(Boolean))].slice(0, 12);
  const merged: GeminiAnalysis = {
    overview: {
      subject: pickText((a) => a.overview.subject),
      category: pickText((a) => a.overview.category),
      summary: pickText((a) => a.overview.summary),
      audience: pickText((a) => a.overview.audience),
      organizer: pickQuoted((a) => a.overview.organizer),
      location: pickQuoted((a) => a.overview.location),
    },
    announcementType: pickQuoted((a) => a.announcementType),
    keyFacts: list("keyFacts", quoted),
    importantDates: list("importantDates", (d) => [`${norm(d.label)}|${norm(d.originalWording)}`, d.sourceQuote ? `${norm(d.originalWording)}|q:${norm(d.sourceQuote)}` : ""]),
    benefits: list("benefits", quoted),
    contacts: list("contacts", (c) => [`${c.type}|${c.value.trim().toLowerCase()}`]),
    eligibility: list("eligibility", quoted),
    requirements: list("requirements", quoted),
    teamRequirements: list("teamRequirements", quoted),
    submissionSteps: list("submissionSteps", quoted),
    costsAndFees: list("costsAndFees", quoted),
    actionItems: list("actionItems", quoted),
    warnings: list("warnings", quoted),
    // Per-part "unknowns" are unreliable (another part may state the fact); missing topics are derived
    // from the merged result instead (missingTopics).
    unknowns: [],
    nextSteps: [],
    translation: {
      sourceLanguage: pickText((a) => a.translation.sourceLanguage),
      needed: translations.some((t) => t.needed),
      summary: translations.map((t) => t.summary).find((s) => s.trim()) ?? "",
      keyPoints,
    },
  };
  return { merged, overCap };
}

/** Sections that no part stated anything for; shown as explicit "not stated" items. */
export function missingTopics(analysis: GeminiAnalysis): Array<{ label: string; detail: string }> {
  const missing: Array<{ label: string; detail: string }> = [];
  const check = (empty: boolean, label: string, detail: string) => { if (empty) missing.push({ label, detail }); };
  check(!analysis.importantDates.length, "Dates and deadlines", "The document does not state any dates or deadlines.");
  check(!analysis.eligibility.length, "Eligibility", "Eligibility criteria were not found in the document.");
  check(!analysis.requirements.length, "Required documents", "Required documents were not found in the document.");
  check(!analysis.submissionSteps.length, "Submission procedure", "The document does not describe how to submit.");
  check(!analysis.costsAndFees.length && !analysis.benefits.length, "Funding and fees", "Funding amounts, fees and restrictions were not found in the document.");
  check(!analysis.contacts.length, "Contacts", "No contact address, link or phone number was found in the document.");
  return missing;
}

// ---------------------------------------------------------------------------------------------
// Conflicts: the same topic stated with different values in different places of the document.

const MONTHS: Record<string, number> = {
  jan: 1, januari: 1, january: 1, feb: 2, februari: 2, february: 2, mar: 3, maret: 3, march: 3, apr: 4, april: 4,
  mei: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, agu: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, okt: 10, oktober: 10, oct: 10, october: 10, nov: 11, november: 11, des: 12, desember: 12, dec: 12, december: 12,
};
/** "14 Agustus 2027" / "August 14, 2027" → "2027-08-14"; undefined when no full date is written. */
export function dayKey(text: string) {
  const lower = text.toLowerCase();
  let match = lower.match(/\b(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})\b/);
  if (match && MONTHS[match[2]]) return `${match[3]}-${String(MONTHS[match[2]]).padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  match = lower.match(/\b([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
  if (match && MONTHS[match[1]]) return `${match[3]}-${String(MONTHS[match[1]]).padStart(2, "0")}-${match[2].padStart(2, "0")}`;
  return undefined;
}
/** Every full date written in the text, as "YYYY-MM-DD", without duplicates. */
export function dayKeys(text: string) {
  const lower = text.toLowerCase();
  const keys = new Set<string>();
  for (const m of lower.matchAll(/\b(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})\b/g)) {
    if (MONTHS[m[2]]) keys.add(`${m[3]}-${String(MONTHS[m[2]]).padStart(2, "0")}-${m[1].padStart(2, "0")}`);
  }
  for (const m of lower.matchAll(/\b([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    if (MONTHS[m[1]]) keys.add(`${m[3]}-${String(MONTHS[m[1]]).padStart(2, "0")}-${m[2].padStart(2, "0")}`);
  }
  return [...keys];
}
/** Money amounts as normalized strings, e.g. "rp 50000000", "usd 1200". */
export function amounts(text: string) {
  return [...text.matchAll(/\b(rp|idr|usd|us\$|\$|eur)\s?\.?\s?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,](\d{1,2}))?(?!\d)/gi)]
    .map((m) => `${m[1].toLowerCase().replace("us$", "usd").replace("$", "usd").replace("idr", "rp")} ${m[2].replace(/[.,]/g, "")}`);
}

const DEADLINE = /\b(batas akhir|batas waktu|tenggat|paling lambat|deadline|closing date|due)\b/i;
const MAXIMUM = /\b(paling banyak|maksimal|maksimum|batas maksimal|plafon|hingga|up to|maximum|at most|cap)\b/i;
const ADDITIONAL = /\b(tambahan|additional|extra|bonus)\b/i;
const OBJECTS: Array<[string, RegExp]> = [
  ["proposal", /\bproposal\b/i],
  ["registration", /\b(pendaftaran|registrasi|registration|apply|application|lamaran)\b/i],
  ["progress report", /\b(laporan kemajuan|progress report)\b/i],
  ["final report", /\b(laporan akhir|final report)\b/i],
  ["contract", /\b(kontrak|contract)\b/i],
];

function dateTopic(item: Finding) {
  const text = `${item.label} ${item.detail}`;
  if (!DEADLINE.test(text)) return undefined;
  const object = OBJECTS.find(([, pattern]) => pattern.test(text))?.[0];
  return object ? `Deadline: ${object}` : undefined;
}
function amountTopic(item: Finding) {
  const text = `${item.label} ${item.detail}`;
  if (!MAXIMUM.test(text) || ADDITIONAL.test(text) || !/\b(dana|hibah|funding|grant|stipend|award|bantuan)\b/i.test(text)) return undefined;
  return "Maximum funding";
}

export type Conflict = NonNullable<PrototypeAnalysis["conflicts"]>[number];

/**
 * Flags findings that state different values for the same topic (a deadline for the same object, or a
 * funding maximum). Detection is conservative: only clearly comparable statements are compared. Both
 * statements stay in the brief with their own citations, marked as needing verification.
 */
export function detectConflicts(analysis: PrototypeAnalysis): Conflict[] {
  const groups = new Map<string, Array<{ item: Finding; value: string }>>();
  const add = (topic: string | undefined, item: Finding, value: string | undefined) => {
    if (!topic || !value || !item.evidenceId) return;
    groups.set(topic, [...(groups.get(topic) ?? []), { item, value }]);
  };
  // Only statements with exactly one date are compared; a schedule listing several dates is not
  // evidence for a particular deadline.
  for (const item of [...analysis.importantDates, ...(analysis.keyFacts ?? [])]) {
    const days = dayKeys(`${item.label} ${item.detail}`);
    add(dateTopic(item), item, days.length === 1 ? days[0] : undefined);
  }
  for (const item of [...analysis.costsAndFees, ...(analysis.benefits ?? []), ...(analysis.keyFacts ?? [])]) {
    const found = amounts(`${item.label} ${item.detail}`);
    add(amountTopic(item), item, found.length === 1 ? found[0] : undefined);
  }
  const conflicts: Conflict[] = [];
  for (const [topic, entries] of groups) {
    const values = new Set(entries.map((entry) => entry.value));
    const anchors = new Set(entries.map((entry) => entry.item.evidenceId));
    if (values.size < 2 || anchors.size < 2) continue;
    const byValue = new Map<string, { item: Finding; value: string }>();
    for (const entry of entries) if (!byValue.has(entry.value)) byValue.set(entry.value, entry);
    conflicts.push({ topic, items: [...byValue.values()].map(({ item }) => ({ findingId: item.id, label: item.label, detail: item.detail, evidenceId: item.evidenceId! })) });
  }
  // Conflicting statements need checking with the issuer.
  const ids = new Set(conflicts.flatMap((conflict) => conflict.items.map((item) => item.findingId)));
  const flag = (items: Finding[] | undefined) => items?.forEach((item) => { if (ids.has(item.id) && item.status === "supported") item.status = "needs-verification"; });
  [analysis.importantDates, analysis.costsAndFees, analysis.benefits, analysis.keyFacts].forEach(flag);
  return conflicts;
}
