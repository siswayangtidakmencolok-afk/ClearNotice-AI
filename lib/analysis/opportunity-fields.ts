import type { Finding, PrototypeAnalysis } from "@/components/workspace/types";

/**
 * The seven opportunity fields of the ClearNotice extraction prompt (program_name, organizer, eligibility,
 * registration_deadline, required_documents, cost, official_registration_link), each { value, evidence }.
 *
 * Derived from an analysis after the evidence check (map-gemini-analysis.ts), so no extra AI call is made
 * and every value rests on a citation found verbatim in the document. A field without verified evidence,
 * or whose wording is unclear or conflicting, is exactly "Not specified." with empty evidence; a conflict
 * keeps the conflicting quotations as evidence. Cost is never assumed to be free. Dates are YYYY-MM-DD only
 * when complete and unambiguous; a missing year, month or day is never guessed.
 */
export const NOT_SPECIFIED = "Not specified.";
export type OpportunityField = { value: string; evidence: string };
export type OpportunityFields = {
  program_name: OpportunityField;
  organizer: OpportunityField;
  eligibility: OpportunityField;
  registration_deadline: OpportunityField;
  required_documents: OpportunityField;
  cost: OpportunityField;
  official_registration_link: OpportunityField;
};

const none = (evidence = ""): OpportunityField => ({ value: NOT_SPECIFIED, evidence });
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];

const MONTHS: Record<string, number> = {
  januari: 1, january: 1, jan: 1, februari: 2, february: 2, feb: 2, pebruari: 2, maret: 3, march: 3, mar: 3, april: 4, apr: 4,
  mei: 5, may: 5, juni: 6, june: 6, jun: 6, juli: 7, july: 7, jul: 7, agustus: 8, august: 8, agu: 8, aug: 8, ags: 8,
  september: 9, sep: 9, sept: 9, oktober: 10, october: 10, okt: 10, oct: 10, november: 11, nopember: 11, nov: 11, desember: 12, december: 12, des: 12, dec: 12,
};
const pad = (value: number) => String(value).padStart(2, "0");
const validDay = (year: number, month: number, day: number) => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
/** Hedged wording: the date is not a stated deadline but an approximation. */
const HEDGED = /\b(sekitar|kira-kira|awal|pertengahan|akhir|paling cepat|diperkirakan|perkiraan|around|about|approximately|early|mid|late|expected|tentative|tba|tbd|soon)\b/i;

/**
 * Normalises a date exactly as far as it is written: "30 Juli 2027", "July 30, 2027", "2027-07-30" →
 * "2027-07-30"; "Juli 2027" → "2027-07". Numeric dates whose day and month could be swapped, dates without
 * a year, and hedged wording are not normalised (undefined): the caller keeps what is written or reports
 * the value as not specified.
 */
export function normalizeDate(text: string): string | undefined {
  const value = text.replace(/\s+/g, " ").trim();
  if (HEDGED.test(value)) return undefined;
  const month = "([A-Za-z]{3,9})\\.?";
  let match = value.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (match && validDay(+match[1], +match[2], +match[3])) return `${match[1]}-${match[2]}-${match[3]}`;
  match = value.match(new RegExp(`\\b(\\d{1,2})\\s+${month}\\s+(\\d{4})\\b`));
  if (match && MONTHS[match[2].toLowerCase()] && validDay(+match[3], MONTHS[match[2].toLowerCase()], +match[1])) return `${match[3]}-${pad(MONTHS[match[2].toLowerCase()])}-${pad(+match[1])}`;
  match = value.match(new RegExp(`\\b${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`));
  if (match && MONTHS[match[1].toLowerCase()] && validDay(+match[3], MONTHS[match[1].toLowerCase()], +match[2])) return `${match[3]}-${pad(MONTHS[match[1].toLowerCase()])}-${pad(+match[2])}`;
  match = value.match(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4})\b/);
  if (match) {
    const [first, second, year] = [+match[1], +match[2], +match[3]];
    // Day-first is only certain when the first number cannot be a month (and the second can).
    if (first > 12 && validDay(year, second, first)) return `${year}-${pad(second)}-${pad(first)}`;
    return undefined;
  }
  match = value.match(new RegExp(`^(?:bulan\\s+)?${month}\\s+(\\d{4})$`, "i"));
  if (match && MONTHS[match[1].toLowerCase()]) return `${match[2]}-${pad(MONTHS[match[1].toLowerCase()])}`;
  return undefined;
}

/** Last day to register, apply or submit; announcement, start, event and result dates are excluded. */
const REGISTRATION = /(pendaftaran|registrasi|mendaftar|daftar|registration|register|application|apply|aplikasi|pengajuan|pengumpulan|pengiriman|submission|submit|unggah|upload|closing date|penutupan)/i;
const DEADLINE = /(batas|deadline|paling lambat|terakhir|ditutup|penutupan|closing|closes|due|last day|akhir)/i;
const NOT_REGISTRATION = /(pengumuman|announcement|hasil|result|mulai|dimulai|start|pelaksanaan|kegiatan|event|acara|pembukaan|dibuka|opening|opens|seleksi tahap|wawancara|interview|final)/i;
const FEE = /(biaya|fee|gratis|free\b|free of charge|tanpa biaya|tidak dipungut|tidak dikenakan|dipungut|membayar|bayar|payment|charge|harga|tiket|ticket|kontribusi|cost)/i;
const FUNDING = /(dana hibah|didanai|pendanaan|funding|grant amount|anggaran|tidak dapat didanai|maksimal dana|paling banyak rp)/i;

export function opportunityFields(analysis: PrototypeAnalysis, source: string): OpportunityFields {
  const quoteOf = (item: { evidenceId?: string }) => analysis.evidence.find((anchor) => anchor.id === item.evidenceId)?.quote ?? "";
  const cited = (items: Finding[] | undefined) => (items ?? []).filter((item) => item.evidenceId && item.status !== "unknown" && quoteOf(item));
  const list = (items: Finding[] | undefined): OpportunityField => {
    const kept = cited(items);
    return kept.length ? { value: unique(kept.map((item) => item.detail.trim())).join("; "), evidence: unique(kept.map(quoteOf)).join(" … ") } : none();
  };

  // Program name: only when written verbatim in the document (whitespace may differ).
  const subject = analysis.overview?.subject?.trim() ?? "";
  const words = subject.split(/\s+/).filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const written = words.length ? source.match(new RegExp(words.join("\\s+"), "i"))?.[0] : undefined;
  const program_name = written ? { value: subject, evidence: written } : none();

  const organizerFinding = analysis.overview?.organizer;
  const organizer = organizerFinding && cited([organizerFinding]).length ? { value: organizerFinding.detail.trim(), evidence: quoteOf(organizerFinding) } : none();

  // Registration deadline: the dates labelled as one; several different dates are a conflict.
  const labelOf = (item: Finding) => item.label.split(": ")[0];
  const wordingOf = (item: Finding) => (item.label.includes(": ") ? item.label.slice(item.label.indexOf(": ") + 2) : item.detail);
  const deadlines = cited(analysis.importantDates).filter((item) => {
    const label = labelOf(item);
    return REGISTRATION.test(label) && DEADLINE.test(label) && !NOT_REGISTRATION.test(label.replace(REGISTRATION, ""));
  });
  let registration_deadline: OpportunityField = none();
  if (deadlines.length) {
    const values = deadlines.map((item) => {
      const wording = wordingOf(item);
      if (HEDGED.test(wording) || HEDGED.test(item.detail)) return undefined;
      return normalizeDate(wording) ?? normalizeDate(item.detail) ?? (item.precision === "exact" ? wording.trim() : undefined);
    });
    const distinct = unique(values.filter((value): value is string => Boolean(value)));
    const evidence = unique(deadlines.map(quoteOf)).join(" … ");
    if (values.some((value) => !value)) registration_deadline = none();
    else if (distinct.length === 1) registration_deadline = { value: distinct[0], evidence };
    else registration_deadline = none(evidence);
  }

  // Cost: a stated fee or an explicit "free" statement, never assumed; funding rules are not a cost.
  const fees = cited([...(analysis.costsAndFees ?? []), ...(analysis.keyFacts ?? [])])
    .filter((item) => FEE.test(`${item.label} ${item.detail}`) && !FUNDING.test(`${item.label} ${item.detail}`));
  const cost = fees.length ? { value: unique(fees.map((item) => item.detail.trim())).join("; "), evidence: unique(fees.map(quoteOf)).join(" … ") } : none();

  // Registration link: a registration_url contact (already checked to be written in the document).
  const links = (analysis.contacts ?? []).filter((contact) => contact.type === "registration_url" && contact.value && source.includes(contact.value));
  const linkValues = unique(links.map((contact) => contact.value));
  const linkEvidence = unique(links.map((contact) => quoteOf(contact) || contact.value)).join(" … ");
  const official_registration_link = linkValues.length === 1 ? { value: linkValues[0], evidence: linkEvidence } : linkValues.length > 1 ? none(linkEvidence) : none();

  return {
    program_name,
    organizer,
    eligibility: list(analysis.eligibility),
    registration_deadline,
    required_documents: list(analysis.requirements),
    cost,
    official_registration_link,
  };
}
