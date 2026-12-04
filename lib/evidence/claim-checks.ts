import { splitSentences } from "../sentence-segmenter";
import { BACK_REFERENCE, matchKey } from "./quote-locator";
import { isTableRow } from "../documents/table-units";

/**
 * Deterministic checks that a finding's wording is supported by the evidence it cites. A quote being
 * present in the document only proves that the quote exists; these checks compare the claim itself with
 * the cited text (plus its context: the sentence referred back to, or the question an answer belongs to).
 *
 *   verified            every check passes
 *   partial             some of the claim is supported and some is not: a listed item or clause is
 *                       missing from the evidence, a named thing is not in it, or the statement is
 *                       assembled from two different sentences
 *   unsupported         nothing in the claim is supported, or the claim changes the evidence's meaning:
 *                       a number or month not in the evidence, a dropped percentage base ("50% of its
 *                       maximum" → "50%"), a reduction the evidence does not describe, or a scope broader
 *                       than a "… tersebut" reference
 *
 * Wording is never changed: the finding keeps its citation and carries the reasons. Every rule is
 * generic: no document-specific words, names, dates or amounts.
 */
export type ClaimIssue =
  | "number-not-in-evidence"
  | "named-term-not-in-evidence"
  | "item-not-in-evidence"
  | "percentage-base-omitted"
  | "reduction-not-in-evidence"
  | "statements-combined"
  | "reference-scope-broadened";
export type Support = "verified" | "partial" | "unsupported";
export type ClaimEvaluation = { support: Support; issues: ClaimIssue[] };

/** Number words that state a quantity. "satu"/"one" are left out: they mostly mean "a" ("dari satu institusi"). */
const NUMBER_WORDS: Record<string, string> = {
  dua: "2", tiga: "3", empat: "4", lima: "5", enam: "6", tujuh: "7", delapan: "8", sembilan: "9", sepuluh: "10",
  two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10",
};
const digitNumbers = (text: string) => [...text.matchAll(/\d+(?:[.,:]\d+)*/g)].map((m) => m[0].replace(/[.,:]/g, "").replace(/^0+(?=\d)/, ""));
const wordNumbers = (text: string) => (text.toLowerCase().match(/\p{L}+/gu) ?? []).filter((word) => NUMBER_WORDS[word]);

/** True when every number in `item` is stated in the evidence ("Rp 25 juta" ↔ "Rp25.000.000"; "tiga" ↔ "3" or "tiga"). */
function numbersStated(item: string, evidence: string) {
  const evidenceDigits = new Set(digitNumbers(evidence));
  const evidenceWords = new Set(wordNumbers(evidence));
  wordNumbers(evidence).forEach((word) => evidenceDigits.add(NUMBER_WORDS[word]));
  const digitsOk = digitNumbers(item).every((value) => {
    if (evidenceDigits.has(value)) return true;
    const scaled = new RegExp(`(?<![\\d.,])${value}\\s*(juta|ribu|miliar|million|thousand|billion)\\b`, "i").exec(item);
    if (!scaled) return false;
    const zeros = { ribu: 3, thousand: 3, juta: 6, million: 6, miliar: 9, billion: 9 }[scaled[1].toLowerCase() as "ribu"];
    return evidenceDigits.has(value + "0".repeat(zeros));
  });
  return digitsOk && wordNumbers(item).every((word) => evidenceWords.has(word) || evidenceDigits.has(NUMBER_WORDS[word]));
}

const MONTH_NAMES: Record<string, number> = {
  januari: 1, january: 1, jan: 1, februari: 2, february: 2, feb: 2, maret: 3, march: 3, april: 4, apr: 4,
  mei: 5, may: 5, juni: 6, june: 6, juli: 7, july: 7, agustus: 8, august: 8, agu: 8, aug: 8,
  september: 9, sept: 9, oktober: 10, october: 10, okt: 10, oct: 10, november: 11, nov: 11,
  desember: 12, december: 12, des: 12, dec: 12,
};
const DAY_NAMES = new Set(["senin", "selasa", "rabu", "kamis", "jumat", "sabtu", "minggu", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);
/** Calendar months named in a text, in either language ("Juni" and "June" are the same month). */
const months = (text: string) => new Set((text.toLowerCase().match(/\p{L}+/gu) ?? []).map((word) => MONTH_NAMES[word]).filter(Boolean));
const isCalendarWord = (word: string) => Boolean(MONTH_NAMES[word]) || DAY_NAMES.has(word);

const REDUCTION = /\b(?:dikurangi|dipotong|berkurang|pengurangan|potongan|mengurangi|reduced|reduces|deducted|deduction|reduction)\b/i;
const STOP = new Set([
  "yang", "dan", "atau", "untuk", "dengan", "dari", "pada", "dalam", "oleh", "akan", "dapat", "tidak", "boleh", "wajib", "harus",
  "dilarang", "setiap", "seluruh", "semua", "para", "bagi", "tersebut", "adalah", "sebagai", "secara", "serta", "juga", "hanya",
  "paling", "lambat", "sedikit", "banyak", "tinggi", "maksimal", "minimal", "maksimum", "minimum", "jika", "apabila", "bila",
  "agar", "atas", "sejak", "hingga", "sampai", "antara", "per", "tiap", "masing", "lainnya", "lain", "sedangkan", "namun", "tetapi",
  "the", "and", "for", "with", "from", "that", "this", "these", "those", "must", "may", "not", "are", "is", "be", "of", "to",
  "in", "on", "by", "all", "any", "each", "only", "allowed", "prohibited", "required", "will", "can", "should", "within",
  "after", "before", "until", "their", "they", "them", "its", "into", "also", "other", "than", "when", "where", "which", "while",
]);
const contentWords = (text: string) => (matchKey(text).match(/\p{L}{4,}/gu) ?? []).filter((word) => !STOP.has(word) && !isCalendarWord(word));
/** Loose word match tolerant of short suffixes ("pendaftaran" ~ "pendaftar"). */
const hasWord = (haystack: string, word: string) => haystack.includes(word.slice(0, Math.max(5, word.length - 3)));
/** A named term, or a syllable abbreviation of words in the evidence ("Sulsel" ~ "Sulawesi Selatan"). */
function hasTerm(haystack: string, term: string) {
  if (hasWord(haystack, term)) return true;
  if (term.length > 8 || term.length < 5) return false;
  const chunks = term.match(/.{1,3}/g) ?? [];
  return new RegExp(`(?<![\\p{L}])${chunks.map((chunk) => `${chunk}\\p{L}*`).join("\\s+")}`, "u").test(haystack);
}

/** Named things in a claim: capitalised words that do not start a sentence or item (abbreviations in capitals are skipped). */
function namedTerms(text: string) {
  const terms: string[] = [];
  for (const part of text.normalize("NFKC").split(/[.;:,!?()]\s*|\s+[-–—]\s+/)) {
    part.trim().split(/[\s/]+/).forEach((word, position) => {
      const clean = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
      if (position === 0 || clean.length < 4 || !/^\p{Lu}\p{Ll}/u.test(clean)) return;
      const lower = clean.toLowerCase();
      if (!STOP.has(lower) && !isCalendarWord(lower)) terms.push(lower);
    });
  }
  return terms;
}

/** Items of a claim: its clauses (sentences, ";", "sedangkan"/"but" contrasts) and the members of a list ("a, b, dan c"). */
function claimItems(claim: string) {
  return claim
    .split(/(?<=[.;!?])\s+|;\s*|,?\s+(?:sedangkan|namun|tetapi|whereas|while|but)\s+/i)
    .flatMap((clause) => (clause.match(/,/g)?.length ?? 0) >= 2 || /,\s*(?:dan|serta|atau|and|or)\s/i.test(clause)
      ? clause.split(/,\s*(?:dan|serta|atau|and|or)\s+|,\s*/i)
      : [clause])
    .map((item) => item.trim())
    .filter((item) => /[\p{L}\p{N}]/u.test(item));
}

/**
 * `claim` is the finding's statement (its detail). `heading` is its label as shown to the reader: a label
 * is a heading, often in title case, not a statement, so only its numbers and months are checked.
 */
export function evaluateClaim(claim: string, evidence: string, heading = ""): ClaimEvaluation {
  const issues = new Set<ClaimIssue>();
  const evidenceKey = matchKey(evidence);
  const claimKey = matchKey(claim);
  if (!claimKey) return { support: "verified", issues: [] };
  let meaningChanged = false;

  // Heading and claim may not name a month or (heading) a number the evidence does not state.
  const evidenceMonths = months(evidence);
  if ([...months(`${heading} ${claim}`)].some((month) => !evidenceMonths.has(month))) { issues.add("number-not-in-evidence"); meaningChanged = true; }
  if (heading && !numbersStated(heading, evidence)) { issues.add("number-not-in-evidence"); meaningChanged = true; }

  // Each item needs its own support: its numbers stated, its named things present, and some of its words.
  let fullItems = 0;
  let weakItems = 0;
  for (const item of claimItems(claim)) {
    const numbersOk = numbersStated(item, evidence);
    const termsOk = namedTerms(item).every((term) => hasTerm(evidenceKey, term));
    const words = contentWords(item);
    // An item made of a date or amount ("Sabtu, 31 Juli 2027 pukul 23.59") is supported by its numbers,
    // also when written in another language than the evidence.
    const wordsOk = !words.length || words.some((word) => hasWord(evidenceKey, word)) || (digitNumbers(item).length > 0 && numbersOk);
    // An item the evidence does not mention at all is missing (partial support); an item the evidence
    // does mention but with a different number changes the meaning (unsupported).
    if (!wordsOk) { issues.add("item-not-in-evidence"); continue; }
    if (!numbersOk) { issues.add("number-not-in-evidence"); meaningChanged = true; continue; }
    if (!termsOk) { issues.add("named-term-not-in-evidence"); weakItems += 1; continue; }
    fullItems += 1;
  }

  // "50% dari nilai maksimumnya" must not become a bare "50%".
  for (const m of evidenceKey.matchAll(/(\d+(?:[.,]\d+)?)\s?(?:%|persen|percent)\s+(?:dari|of)\s/g)) {
    const bare = new RegExp(`(?<![\\d.,])${m[1].replace(".", "\\.")}\\s?(?:%|persen|percent)(?!\\s+(?:dari|of)\\s)`, "i");
    if (bare.test(claimKey)) { issues.add("percentage-base-omitted"); meaningChanged = true; }
  }
  // A reduction ("dikurangi 50%") the evidence does not describe.
  if (REDUCTION.test(claimKey) && !REDUCTION.test(evidenceKey)) { issues.add("reduction-not-in-evidence"); meaningChanged = true; }
  // "kriteria tersebut dinilai …": a claim that keeps neither the reference nor its noun is broader than the evidence.
  for (const m of evidenceKey.matchAll(/(?<![\p{L}])(\p{L}+)\s+tersebut(?![\p{L}])/gu)) {
    if (["hal", "yang", "waktu"].includes(m[1])) continue;
    if (!claimKey.includes("tersebut") && !hasWord(claimKey, m[1])) { issues.add("reference-scope-broadened"); meaningChanged = true; }
  }
  // One statement must come from one sentence: a clause whose words are found in the evidence only by
  // combining two sentences ("Drone …" from one, "… dilarang di area pameran" from another) is not stated.
  // A table row is one statement, whatever punctuation its cells contain.
  // A sentence that refers back ("kriteria tersebut") forms one statement with the sentence before it.
  const sentences = evidence.split("\n")
    .flatMap((part) => (isTableRow(part) ? [part] : splitSentences(part)))
    .reduce<string[]>((joined, sentence) => {
      if (joined.length && BACK_REFERENCE.test(sentence)) joined[joined.length - 1] += ` ${sentence}`;
      else joined.push(sentence);
      return joined;
    }, [])
    .map(matchKey)
    .filter(Boolean);
  if (sentences.length > 1) {
    for (const clause of claimKey.split(/[.;,:]\s+|\s+(?:dan|serta|lalu|sedangkan|namun|tetapi|and|but)\s+/)) {
      const terms = [...new Set(contentWords(clause))].filter((word) => hasWord(evidenceKey, word));
      if (terms.length >= 2 && !sentences.some((sentence) => terms.every((word) => hasWord(sentence, word)))) issues.add("statements-combined");
    }
  }

  const support: Support = meaningChanged || fullItems + weakItems === 0
    ? "unsupported"
    : issues.size ? "partial" : "verified";
  return { support, issues: [...issues] };
}
