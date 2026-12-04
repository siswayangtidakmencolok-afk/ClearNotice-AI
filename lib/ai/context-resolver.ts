import type { ChatTurn } from "@/lib/ai/langflow-client";

/**
 * Deterministic context handling for ClearNotice Navigator (no extra LLM call, so it costs no quota
 * and cannot fail independently):
 *  - detects follow-ups and vague messages,
 *  - builds a standalone retrieval query from the conversation before searching documents,
 *  - decides whether the active announcement analysis is relevant,
 *  - keeps recent turns verbatim and compresses older turns into a short summary,
 *  - asks one focused clarification when a vague message has no context at all.
 */

/** Compact, size-capped summary of the active announcement analysis (sent by the browser). */
export type InvestigationContext = {
  subject: string;
  category?: string;
  organizer?: string;
  summary?: string;
  isDemo: boolean;
  dates: string[];
  eligibility: string[];
  requirements: string[];
  costs: string[];
  unknowns: string[];
};

export type Intent =
  | "GENERAL_CHAT" | "APPLICATION_HELP" | "DOCUMENT_QUESTION" | "DOCUMENT_ANALYSIS" | "DOCUMENT_VERIFICATION"
  | "FOLLOW_UP" | "USER_CORRECTION" | "FEEDBACK" | "TROUBLESHOOTING" | "CLARIFICATION";

export const MAX_INVESTIGATION_CHARS = 4_000;
const RECENT_TURNS = 8;
const SUMMARY_TURN_CHARS = 160;

const REFERENCE_WORDS = /\b(ini|itu|tersebut|tadi|sebelumnya|barusan|nya|bagian (pertama|kedua|ketiga|terakhir)|poin|nomor|lanjut(kan)?|lagi|it|this|that|these|those|above|previous|earlier|second|first|last|continue)\b|\w+nya\b/i;
const VAGUE = /^(saya |aku )?(kesulitan|bingung|tidak (paham|mengerti|ngerti)|gak (paham|ngerti)|nggak (paham|ngerti)|masih bingung|help|tolong|bantu( saya)?|i'?m (stuck|confused|lost)|i don'?t (get|understand) it)[.!?]*$/i;
const ANNOUNCEMENT_TOPIC = /\b(beasiswa|scholarship|pengumuman|announcement|lowongan|kompetisi|lomba|hibah|grant|program|pendaftaran|registration|syarat\w*|persyaratan|requirement\w*|kelayakan|eligib\w*|tenggat|batas waktu|batas akhir|deadline|pengajuan|proposal|submission|submit\w*|tim|team\w*|anggota|member\w*|peserta|pelamar|applicant\w*|usia|umur|age limit|kuota|quota|dana|funding|stipend\w*|tunjangan|jadwal|tanggal|biaya|fee\w*|manfaat|benefit\w*|kontak|contact|penyelenggara|organi[sz]er|dokumen yang (diperlukan|dibutuhkan)|cara (daftar|mendaftar)|apply|kesulitan|bingung)\b/i;
/** ClearNotice feature names and how-to phrasing: questions about the app, never about a document's content. */
const APP_FEATURE = /\b(source document|evidence ledger|analysis brief|document library|onboarding( guide)?|workspace|new investigation|fitur|feature|menu|cara (pakai|menggunakan|kerja|upload|unggah|mengunggah|menghapus|hapus)|how to (upload|use|delete)|how (do|does) (i|it|clearnotice)|aplikasi ini|this app)\b/i;
const APP_TOPIC = new RegExp(`${APP_FEATURE.source}|\\b(clearnotice|navigator)\\b`, "i");
const CORRECTION = /^(bukan|salah|keliru|itu (salah|keliru|tidak benar)|no,|wrong|that'?s (wrong|incorrect)|incorrect)\b/i;
const TROUBLE = /\b(error|gagal|tidak bisa|nggak bisa|gak bisa|cannot|can'?t|failed|rusak|lambat|timeout|kesulitan|masalah|problem)\b/i;
const VERIFY = /\b(asli|palsu|resmi|official|valid|penipuan|scam|hoax|fake|legit\w*|verifikasi|verify)\b/i;
const ANALYZE = /\b(analisis|analisa|analyze|analyse|ringkas\w*|rangkum\w*|summari[sz]e|jelaskan isi)\b/i;

const wordCount = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;

export function isVague(message: string) {
  return VAGUE.test(message.trim());
}

/** A message that depends on earlier context: very short, vague, or using a reference word. */
export function isFollowUp(message: string) {
  // "Apa itu X?" / "What is this X" are definitions, not references to earlier context.
  const withoutIdioms = message.replace(/\b(apa itu|apakah itu|what is|what are|what's)\b/gi, " ");
  return isVague(message) || wordCount(message) <= 4 || REFERENCE_WORDS.test(withoutIdioms);
}

/** About ClearNotice in general (intent hint). */
export function isApplicationQuestion(message: string) {
  return APP_TOPIC.test(message);
}

/** Names a ClearNotice feature or asks how to use the app; such questions never take the document path. */
export function isFeatureQuestion(message: string) {
  return APP_FEATURE.test(message);
}

/** Whether the active analysis should be part of the context for this message. */
export function investigationRelevant(message: string, history: ChatTurn[], investigation?: InvestigationContext) {
  if (!investigation) return false;
  if (isApplicationQuestion(message) && !ANNOUNCEMENT_TOPIC.test(message)) return false;
  if (ANNOUNCEMENT_TOPIC.test(message) || isVague(message)) return true;
  const subjectWords = investigation.subject.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 4);
  const lower = message.toLowerCase();
  if (subjectWords.some((word) => lower.includes(word))) return true;
  // A short follow-up at the start of a conversation most likely refers to the announcement on screen.
  return isFollowUp(message) && history.length === 0;
}

/**
 * Standalone query for document retrieval. A follow-up such as "Apa syaratnya?" is searched together
 * with the previous user question and, when relevant, the active announcement's subject, so the search
 * looks for the topic under discussion instead of the words "apa syaratnya" alone.
 */
export function resolveRetrievalQuery(message: string, history: ChatTurn[], investigation?: InvestigationContext) {
  const parts = [message];
  const followUp = isFollowUp(message);
  if (followUp) {
    const previousUser = [...history].reverse().filter((turn) => turn.role === "user").slice(0, 2).map((turn) => turn.text.slice(0, 300));
    parts.push(...previousUser.reverse());
  }
  const useInvestigation = investigationRelevant(message, history, investigation);
  if (useInvestigation && investigation) parts.push(investigation.subject);
  return { query: parts.join(" \n "), followUp, usedHistory: followUp && history.length > 0, usedInvestigation: useInvestigation };
}

/** Hint for routing and diagnostics; never used to refuse a question. */
export function classifyIntent(message: string, history: ChatTurn[], documentsRequired: boolean): Intent {
  const text = message.trim();
  if (CORRECTION.test(text) && history.length) return "USER_CORRECTION";
  if (isVague(text)) return history.length ? "FOLLOW_UP" : "CLARIFICATION";
  if (VERIFY.test(text)) return "DOCUMENT_VERIFICATION";
  if (isApplicationQuestion(text)) return TROUBLE.test(text) ? "TROUBLESHOOTING" : "APPLICATION_HELP";
  if (documentsRequired) return ANALYZE.test(text) ? "DOCUMENT_ANALYSIS" : "DOCUMENT_QUESTION";
  if (TROUBLE.test(text)) return "TROUBLESHOOTING";
  if (history.length && isFollowUp(text)) return "FOLLOW_UP";
  return "GENERAL_CHAT";
}

/**
 * One focused clarification when a vague message has nothing to refer to (no conversation, no active
 * analysis, no stored summary). Returns undefined when context exists.
 */
export function clarificationFor(message: string, history: ChatTurn[], investigation: InvestigationContext | undefined) {
  if (history.length || investigation) return undefined;
  if (isVague(message)) {
    return "Saya ingin membantu. Bagian mana yang sedang menyulitkan Anda: memahami isi sebuah pengumuman (misalnya syarat atau tenggat waktu), menggunakan fitur ClearNotice (misalnya mengunggah dokumen atau membaca Evidence Ledger), atau hal lain?";
  }
  if (dependsOnContext(message)) {
    return "Pengumuman atau dokumen mana yang Anda maksud? Sebutkan namanya, buka analisisnya di Workspace, atau tanyakan tentang dokumen di Document Library.";
  }
  return undefined;
}

/** "-nya" words that are adverbs, not references to something mentioned earlier. */
const ADVERB_NYA = /\b(biasanya|sebenarnya|lainnya|akhirnya|misalnya|sepertinya|rupanya|selanjutnya|sebaliknya|seharusnya|tampaknya|kayaknya|sebelumnya|umumnya|khususnya|terutama|bahkan)\b/gi;
/** What is being asked about (requirement, deadline, part, ...), as opposed to which document. */
const FACET_WORDS = new Set([
  "syarat", "persyaratan", "kelayakan", "batas", "waktu", "tenggat", "deadline", "jadwal", "tanggal", "kapan", "biaya", "manfaat", "kontak",
  "maksud", "arti", "bagian", "poin", "nomor", "cara", "daftar", "mendaftar", "dokumen", "isi", "penjelasan", "jelaskan", "detail", "lengkap",
  "memahami", "paham", "mengerti", "kesulitan", "bingung", "pertama", "kedua", "ketiga", "terakhir", "lanjut", "lagi", "requirements",
  "requirement", "date", "fee", "fees", "part", "section", "meaning", "mean", "explain", "more",
]);
const STOP = new Set(["apa", "saja", "yang", "dan", "atau", "ini", "itu", "tersebut", "tadi", "saya", "aku", "bisa", "tolong", "mohon", "dari", "di", "ke", "untuk", "dengan", "nya", "berapa", "bagaimana", "tentang", "mengenai", "about", "what", "is", "the", "of", "this", "that", "it", "can", "you", "please", "when"]);

/**
 * A short question that only names a facet ("syaratnya", "batas waktunya", "bagian itu") and refers
 * back to something, without naming the document or topic itself. Such a question cannot be answered
 * without earlier context. "Apa itu X?" and adverbs such as "biasanya" are not references.
 */
export function dependsOnContext(message: string) {
  const text = message.replace(/\b(apa itu|apakah itu|what is|what are|what's)\b/gi, " ").replace(ADVERB_NYA, " ");
  if (!REFERENCE_WORDS.test(text)) return false;
  const words = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)
    .map((word) => (word.length > 5 && word.endsWith("nya") ? word.slice(0, -3) : word));
  const subjectWords = words.filter((word) => word.length >= 2 && !STOP.has(word) && !FACET_WORDS.has(word));
  return subjectWords.length === 0;
}

/**
 * Keeps the last RECENT_TURNS turns verbatim and turns older ones into a compact summary line per
 * user question, so long conversations stay bounded without losing the topics discussed.
 */
export function compactHistory(history: ChatTurn[], storedSummary?: string): { recent: ChatTurn[]; summary?: string } {
  if (history.length <= RECENT_TURNS) return { recent: history, summary: storedSummary || undefined };
  const older = history.slice(0, history.length - RECENT_TURNS);
  const lines = older
    .filter((turn) => turn.role === "user")
    .map((turn) => `- Pengguna bertanya: ${turn.text.replace(/\s+/g, " ").slice(0, SUMMARY_TURN_CHARS)}`);
  const summary = [storedSummary, ...lines].filter(Boolean).join("\n").slice(-2_000);
  return { recent: history.slice(-RECENT_TURNS), summary: summary || undefined };
}

/** Plain-text rendering of the investigation for the prompt, capped at MAX_INVESTIGATION_CHARS. */
export function renderInvestigation(investigation: InvestigationContext) {
  const list = (title: string, items: string[]) => (items.length ? `${title}:\n${items.map((item) => `- ${item}`).join("\n")}` : "");
  return [
    `Subject: ${investigation.subject}${investigation.isDemo ? " (fictional demo sample)" : ""}`,
    investigation.category ? `Category: ${investigation.category}` : "",
    investigation.organizer ? `Organizer (as stated in the source, not verified): ${investigation.organizer}` : "",
    investigation.summary ? `Summary: ${investigation.summary}` : "",
    list("Important dates", investigation.dates),
    list("Eligibility", investigation.eligibility),
    list("Requirements", investigation.requirements),
    list("Costs and fees", investigation.costs),
    list("Not stated in the source", investigation.unknowns),
  ].filter(Boolean).join("\n").slice(0, MAX_INVESTIGATION_CHARS);
}
