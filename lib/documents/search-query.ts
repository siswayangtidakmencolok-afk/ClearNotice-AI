/**
 * Builds the full-text query for uploaded-document search.
 *
 * The previous query passed the whole question to `websearch_to_tsquery`, which ANDs every word, so a
 * natural question ("Apa saja syarat yang harus dipenuhi?") only matched a passage containing all of
 * "apa", "saja", "yang", ... Here question words and common function words are removed, the remaining
 * terms are OR-ed, and `ts_rank` orders passages by how many terms they contain. Terms are reduced to
 * letters/digits, so the output is always a valid `to_tsquery('simple', ...)` expression.
 */

const STOPWORDS = new Set([
  // Indonesian
  "apa", "apakah", "siapa", "kapan", "dimana", "di", "mana", "bagaimana", "berapa", "mengapa", "kenapa", "yang", "dan", "atau", "ini", "itu",
  "tersebut", "saja", "ada", "adalah", "untuk", "dari", "ke", "pada", "dengan", "dalam", "akan", "sudah", "belum", "bisa", "dapat", "harus",
  "saya", "aku", "kamu", "anda", "kami", "kita", "mereka", "nya", "tolong", "mohon", "jelaskan", "sebutkan", "berikan", "apakah", "tadi",
  "juga", "lagi", "tentang", "mengenai", "seperti", "secara", "oleh", "jika", "kalau", "maka", "agar", "supaya", "pun", "lah", "kah",
  "dokumen", "berkas", "file", "pdf", "unggah", "diunggah", "upload", "menurut", "berdasarkan", "tertulis", "disebutkan", "isi", "bagian",
  // English
  "what", "who", "when", "where", "which", "how", "why", "is", "are", "was", "were", "the", "a", "an", "of", "to", "in", "on", "for", "and",
  "or", "this", "that", "these", "those", "it", "its", "do", "does", "did", "be", "can", "could", "should", "my", "me", "i", "you", "your",
  "please", "tell", "about", "document", "documents", "uploaded", "according",
]);

const MAX_TERMS = 12;

/** Normalized search terms: lower case, letters/digits only, no stopwords, deduplicated, at most 12. */
export function searchTerms(question: string): string[] {
  const words = question
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.replace(/^(nya|ku|mu)$/u, ""))
    .map((word) => word.length > 5 ? word.replace(/(nya|lah|kah)$/u, "") : word)
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
  return [...new Set(words)].slice(0, MAX_TERMS);
}

/** `to_tsquery('simple', ...)` expression OR-ing the terms, with prefix matching for longer terms; null when nothing is searchable. */
export function orTsQuery(question: string): string | null {
  const terms = searchTerms(question);
  if (!terms.length) return null;
  return terms.map((term) => (term.length >= 4 ? `${term}:*` : term)).join(" | ");
}
