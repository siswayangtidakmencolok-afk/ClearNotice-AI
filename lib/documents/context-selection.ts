import type { DocumentChunk } from "./types";

/**
 * Chooses the passages a document question is answered from, over ALL passages of the selected documents
 * (not only the nearest full-text hits), so long documents are searched from the first to the last section:
 *
 * - query terms are expanded with generic synonyms of the topic asked about (deadline, registration,
 *   eligibility, cost, contact, link, documents, prizes), in Indonesian and English;
 * - passages are scored by the rarity of the terms they contain, so a rule stated once in a distant section
 *   outranks words that appear everywhere;
 * - a follow-up ("jelaskan lebih lengkap", "what else?") also uses the previous question's terms, and asks
 *   for more passages;
 * - each hit brings its neighbouring passages (heading, table caption, the sentence before) for context;
 * - broad questions (summary, main content) and questions with few hits add an evenly spread sample of the
 *   whole document, so the answer is not built from the first pages only;
 * - several documents share the budget fairly.
 *
 * Passages are returned in reading order with their original text and page; nothing is rewritten.
 */
export type ChatTurn = { role: "user" | "assistant"; content: string };
export type ContextStats = {
  /** Passages searched (all passages of the selected documents). */
  searched: number;
  /** Passages that matched the question's terms. */
  matched: number;
  /** Passages sent to the model. */
  selected: number;
  documents: number;
  /** True when the question was read as a follow-up of the previous one. */
  followUp: boolean;
  /** True when an evenly spread sample of the documents was added. */
  overview: boolean;
};

const STOPWORDS = new Set(("yang dan atau apa saja untuk dengan dari pada ini itu ada adalah akan dalam tidak bisa dapat juga sebagai oleh ke di kepada bagi agar jika kalau bagaimana berapa siapa mana mengapa kenapa tolong mohon saya kami kita anda dokumen tersebut lebih jelaskan sebutkan tentang " +
  "the and or what which who whom whose how when where why are is was were be been for with from that this these those there their them they you your our can could would should will shall about into onto please tell me explain list document").split(/\s+/));

/** Generic topic synonyms; never document-specific. */
const EXPANSIONS: Array<[RegExp, string[]]> = [
  [/(deadline|tenggat|batas|kapan|tanggal|jadwal|paling lambat|terakhir|ditutup|due|when|date|schedule|closing)/i, ["batas", "lambat", "tanggal", "jadwal", "periode", "ditutup", "deadline", "pukul", "wita", "wib", "wit"]],
  [/(daftar|registrasi|pendaftaran|register|registration|sign up|apply|application)/i, ["pendaftaran", "daftar", "registrasi", "periode", "mendaftar", "registration", "apply"]],
  [/(pengumpulan|submission|submit|kirim|unggah|upload|proposal)/i, ["pengumpulan", "unggah", "diunggah", "proposal", "submission", "portal", "format"]],
  [/(syarat|eligib|kelayakan|boleh ikut|siapa|peserta|persyaratan|kriteria|requirement|who can)/i, ["syarat", "peserta", "persyaratan", "ketentuan", "memenuhi", "divisi", "usia", "berusia", "mahasiswa", "siswa", "warga", "negara", "aktif", "tim", "eligible", "eligibility"]],
  [/(biaya|fee|bayar|gratis|harga|cost|price|free)/i, ["biaya", "dipungut", "dikenai", "gratis", "bayar", "fee", "free"]],
  [/(kontak|hubungi|narahubung|email|surel|telepon|whatsapp|contact|phone)/i, ["kontak", "surel", "email", "narahubung", "telepon", "whatsapp", "hubungi", "layanan", "contact"]],
  [/(link|tautan|url|laman|situs|portal|website|web)/i, ["laman", "portal", "tautan", "situs", "website", "http", "https", "www"]],
  [/(dokumen|berkas|lampiran|persyaratan dokumen|documents?|attachments?)/i, ["dokumen", "berkas", "lampiran", "unggah", "surat", "format", "pdf"]],
  [/(hadiah|manfaat|benefit|prize|juara|reward|award)/i, ["hadiah", "juara", "manfaat", "inkubasi", "uang", "prize"]],
  [/(sanksi|diskualifikasi|larangan|pelanggaran|penalty|disqualif)/i, ["diskualifikasi", "sanksi", "pelanggaran", "dilarang", "larangan"]],
];
const FOLLOW_UP = /^(jelaskan|lebih|lanjut|teruskan|lalu|terus|bagaimana dengan|apa lagi|selain itu|kenapa|mengapa|maksudnya|contohnya|explain|more|elaborate|continue|and |what else|why)\b|lebih (lengkap|detail|rinci|jelas)|more (detail|complete|fully)|in more detail|jelaskan (lagi|ulang)/i;
const COMPLETE = /lebih (lengkap|detail|rinci)|secara (lengkap|rinci|detail)|semua|seluruh|selengkap|more (detail|complete|fully)|in (full )?detail|complete|all /i;
const BROAD = /(ringkas|ringkasan|rangkum|isi utama|garis besar|gambaran umum|inti|summary|summari[sz]e|overview|main points|what is this document)/i;

const MAX_CONTEXT_CHARS = 30_000;

export const termsOf = (text: string) => (text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? []).filter((word) => word.length >= 3 && !STOPWORDS.has(word));

export function isFollowUp(question: string, history: ChatTurn[]) {
  if (!history.some((turn) => turn.role === "user")) return false;
  return FOLLOW_UP.test(question.trim()) || termsOf(question).length <= 2;
}

/** The question's terms, the previous question's terms for a follow-up, and topic synonyms. */
/** `feedback`: the question is feedback on the previous answer, so it is always a follow-up asking for more. */
export function expandQuery(question: string, history: ChatTurn[] = [], feedback = false) {
  const followUp = feedback ? history.some((turn) => turn.role === "user") : isFollowUp(question, history);
  const previous = followUp ? [...history].reverse().find((turn) => turn.role === "user")?.content ?? "" : "";
  const text = `${question} ${previous}`;
  const terms = new Set(termsOf(text));
  for (const [pattern, extra] of EXPANSIONS) if (pattern.test(text)) extra.forEach((term) => terms.add(term));
  return { terms: [...terms], followUp, complete: (feedback && followUp) || COMPLETE.test(question), broad: BROAD.test(text) };
}

const indexOf = (chunk: DocumentChunk) => Number(chunk.chunkId.split(":").pop()) || 0;

export function selectContext(question: string, chunks: DocumentChunk[], history: ChatTurn[] = [], options: { maxChars?: number; feedback?: boolean } = {}): { chunks: DocumentChunk[]; stats: ContextStats } {
  const maxChars = options.maxChars ?? MAX_CONTEXT_CHARS;
  const { terms, followUp, complete, broad } = expandQuery(question, history, options.feedback);
  const docs = [...new Set(chunks.map((chunk) => chunk.documentId))];
  const tokens = chunks.map((chunk) => new Set(termsOf(chunk.text)));
  // Rarer terms weigh more (inverse document frequency over the passages searched).
  const weight = new Map(terms.map((term) => {
    const df = tokens.reduce((count, set) => count + (set.has(term) || [...set].some((word) => word.startsWith(term) && term.length >= 5) ? 1 : 0), 0);
    return [term, df ? Math.log(1 + chunks.length / df) : 0];
  }));
  const scored = chunks.map((chunk, position) => {
    let score = 0;
    for (const term of terms) {
      const set = tokens[position];
      if (set.has(term) || (term.length >= 5 && [...set].some((word) => word.startsWith(term)))) score += weight.get(term) ?? 0;
    }
    return { chunk, position, score };
  });
  const matched = scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.position - b.position);

  const picked = new Set<number>();
  let used = 0;
  const take = (position: number) => {
    if (picked.has(position) || position < 0 || position >= chunks.length) return false;
    const size = chunks[position].text.length;
    if (used + size > maxChars) return false;
    picked.add(position);
    used += size;
    return true;
  };
  const hitBudget = complete || followUp ? 26 : 16;
  // Fair share: hits are taken round-robin across documents, best first within each.
  const byDoc = docs.map((id) => matched.filter((item) => item.chunk.documentId === id));
  for (let round = 0, taken = 0; taken < hitBudget && byDoc.some((list) => list.length > round); round += 1) {
    for (const list of byDoc) if (list[round] && take(list[round].position)) taken += 1;
  }
  // Neighbours of the strongest hits: the heading, caption or sentence that gives a passage its meaning.
  for (const position of [...picked].slice(0, 10)) {
    for (const neighbour of [position - 1, position + 1]) {
      if (chunks[neighbour]?.documentId === chunks[position].documentId) take(neighbour);
    }
  }
  // Broad questions, or too few hits: an evenly spread sample of every selected document.
  const overview = broad || matched.length < 4;
  if (overview) {
    for (const id of docs) {
      const positions = chunks.map((chunk, position) => (chunk.documentId === id ? position : -1)).filter((position) => position >= 0);
      const step = Math.max(1, Math.floor(positions.length / 12));
      for (let index = 0; index < positions.length; index += step) take(positions[index]);
    }
  }
  const selected = [...picked].sort((a, b) => docs.indexOf(chunks[a].documentId) - docs.indexOf(chunks[b].documentId) || indexOf(chunks[a]) - indexOf(chunks[b])).map((position) => chunks[position]);
  return { chunks: selected, stats: { searched: chunks.length, matched: matched.length, selected: selected.length, documents: docs.length, followUp, overview } };
}

/** Removes URLs, email addresses and phone numbers that are not written in the supplied passages. */
export function removeUnsupportedContacts(answer: string, chunks: DocumentChunk[]) {
  const evidence = chunks.map((chunk) => chunk.text).join("\n").toLowerCase();
  const digits = evidence.replace(/\D/g, "");
  let removed = 0;
  const replacement = "[tidak tercantum dalam dokumen]";
  const text = answer
    .replace(/\bhttps?:\/\/[^\s)\]>"']+|\bwww\.[^\s)\]>"']+/gi, (url) => {
      const bare = url.replace(/[.,;:]+$/, "").toLowerCase().replace(/^https?:\/\//, "");
      if (evidence.includes(bare)) return url;
      removed += 1;
      return replacement;
    })
    // Links without a scheme ("site.example/daftar").
    .replace(/(?<![@\w.\/-])[a-z0-9-]+(\.[a-z0-9-]*[a-z][a-z0-9-]*)+\/[^\s)\]>"']*/gi, (link) => {
      const bare = link.replace(/[.,;:]+$/, "").toLowerCase();
      if (evidence.includes(bare)) return link;
      removed += 1;
      return replacement;
    })
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (email) => {
      if (evidence.includes(email.toLowerCase())) return email;
      removed += 1;
      return replacement;
    })
    .replace(/(\+?\d[\d\s().-]{7,}\d)/g, (phone) => {
      const number = phone.replace(/\D/g, "");
      if (number.length < 8 || digits.includes(number) || /^(19|20)\d{2}/.test(number) && number.length <= 8) return phone;
      removed += 1;
      return replacement;
    });
  return { text, removed };
}
