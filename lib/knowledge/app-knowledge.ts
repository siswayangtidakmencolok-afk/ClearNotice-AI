/**
 * Verified ClearNotice application knowledge used by ClearNotice Navigator for "how does ClearNotice
 * work" questions. Every statement was checked against the code on 2026-12-02 (see
 * .project-ai/knowledge/README.md). Do not describe features here that the code does not implement.
 *
 * Kept as TypeScript (not Markdown) so it is bundled with the serverless function and versioned with
 * the code it describes.
 */

export const APP_KNOWLEDGE_VERSION = "2026-12-02.1";

export type KnowledgeSection = { id: string; title: string; keywords: string[]; text: string };

export const APP_KNOWLEDGE: KnowledgeSection[] = [
  {
    id: "purpose",
    title: "What ClearNotice AI is",
    keywords: ["clearnotice", "tujuan clearnotice", "fungsi clearnotice", "fitur clearnotice", "aplikasi ini", "this app", "features", "fitur"],
    text: "ClearNotice AI helps people understand announcements and documents such as scholarship, grant, competition or job notices. It extracts the text, produces an AI-assisted analysis (summary, dates, eligibility, requirements, costs, benefits, contacts, warnings, unknowns, next steps) and links findings to verbatim passages of the source. It is an analysis aid: it does not verify that an announcement is official, valid or safe, and it is not the issuer, a government body or a legal auditor. Main pages: Workspace, Analysis Brief, Source Document, Evidence Ledger, AI Assistant, Document Library, Onboarding Guide.",
  },
  {
    id: "workspace",
    title: "Workspace and New Investigation",
    keywords: ["workspace", "investigasi", "investigation", "new investigation", "mulai", "baru", "analisis", "analyze", "analisa", "tempel", "paste", "unggah pengumuman", "sample", "contoh", "demo"],
    text: "The Workspace (home page) is where an investigation starts: paste announcement text or upload a PDF, DOCX or TXT file, give consent, and run the analysis. The analysis is sent to Google Gemini, with OpenRouter free models as fallback. 'New Investigation' clears the current source, file, analysis and selected evidence, and removes the saved investigation from this browser. The current investigation is stored only in this browser (localStorage), not on the server. A built-in demo sample (a fictional grant announcement) can be loaded to see how the analysis looks; its issuer and dates are fictional.",
  },
  {
    id: "analysis-brief",
    title: "Analysis Brief",
    keywords: ["analysis brief", "brief", "ringkasan", "summary", "hasil analisis", "temuan", "findings", "persyaratan", "tenggat", "deadline"],
    text: "The Analysis Brief shows the structured result of the analysis: overview, key facts, important dates, eligibility, requirements, costs and fees, benefits, contacts, action items, warnings, unknowns (information the source does not state) and next steps, plus a translation summary when the source is in another language. Each finding has a status (supported, needs verification, unknown) and, where possible, a link to the source passage. Contacts are kept only if they appear verbatim in the source.",
  },
  {
    id: "source-document",
    title: "Source Document",
    keywords: ["source document", "dokumen sumber", "teks asli", "original text", "paragraf", "paragraph", "annotated", "clean", "highlight", "sorot"],
    text: "Source Document shows the full text of the current announcement split into paragraphs. In annotated mode, passages used as evidence are highlighted; selecting a finding or evidence item jumps to its passage. Clean mode shows the plain text, and in-document search finds words in the text. For uploaded or pasted documents the issuer and publication date are not verified by ClearNotice; only the demo sample shows (fictional) issuer details. Difference from Evidence Ledger: Source Document is the whole text; Evidence Ledger is the list of findings-to-passage links.",
  },
  {
    id: "evidence-ledger",
    title: "Evidence Ledger",
    keywords: ["evidence ledger", "ledger", "bukti", "evidence", "kutipan", "quote", "citation", "sitasi", "verbatim", "missing from source", "audit"],
    text: "The Evidence Ledger lists every finding of the analysis with the verbatim source passage that supports it, grouped by status: supported (direct verbatim match), caveat or open clause (needs verification), and unknown or missing from the source. 'Jump to passage' opens the passage in Source Document. A quote is only shown if it appears in the source text; findings without a passage are marked as missing rather than given an invented quote. Difference from Source Document: the Ledger is the evidence index (finding to passage), Source Document is the full text.",
  },
  {
    id: "document-library",
    title: "Document Library",
    keywords: ["document library", "perpustakaan", "library", "simpan", "save", "upload", "unggah", "dokumen saya", "my documents", "compare", "bandingkan", "hapus", "delete"],
    text: "The Document Library saves uploaded PDF, DOCX or TXT documents on the server (Neon PostgreSQL) for this browser session only; other browsers and sessions cannot see them. Saved documents are split into passages for search. You can ask a question about one selected document or compare two to ten documents; answers quote passages verbatim. Scanned or image-only PDFs cannot be read: OCR is not supported. Documents can be deleted by their owner session. Clearing browser cookies starts a new session, and earlier saved documents are no longer reachable from that browser.",
  },
  {
    id: "assistant",
    title: "AI Assistant (ClearNotice Navigator)",
    keywords: ["assistant", "asisten", "navigator", "chat", "tanya", "ask", "riwayat", "history", "percakapan", "conversation"],
    text: "ClearNotice Navigator answers general questions and questions about ClearNotice, the active announcement analysis in the Workspace, the shared ClearNotice knowledge base and the user's saved documents. It understands follow-up questions within the current conversation. Each answer is labelled with its basis: general AI knowledge, ClearNotice documentation, active analysis, shared knowledge base or the user's documents. Document questions are answered only from retrieved passages, and quotes are checked to appear verbatim; if nothing relevant is found, or the search is unavailable, it says so. 'Answer only from documents' disables general-knowledge answers. The conversation is kept only in the current browser tab and is cleared with 'Clear conversation'; Navigator does not remember earlier conversations.",
  },
  {
    id: "onboarding",
    title: "Onboarding Guide",
    keywords: ["onboarding", "panduan", "guide", "welcome", "how it works", "cara kerja", "cara pakai", "how to use", "mulai", "getting started", "tutorial"],
    text: "The Onboarding Guide (Welcome, How it works, Ready to begin) explains the workflow: provide an announcement, give consent, run the analysis, read the Analysis Brief, check findings against Source Document and the Evidence Ledger, then confirm important details with the issuer through official channels. A sample analysis can be inspected without uploading anything.",
  },
  {
    id: "upload-extraction",
    title: "Upload, extraction and retrieval",
    keywords: ["cara upload", "cara unggah", "cara mengunggah", "how to upload", "upload", "unggah", "ekstraksi", "extract", "pdf", "docx", "txt", "scan", "ocr", "gagal", "error", "tidak bisa", "teks", "retrieval", "pencarian", "search"],
    text: "Supported files: PDF with selectable text, DOCX and TXT. Text is extracted on the server; PDFs with little or no selectable text (scanned or image-only) are rejected because OCR is not supported. Saved documents are split into passages and searched by keywords for each question; Navigator only cites passages that the search actually returned. If nothing relevant is found, Navigator says so instead of guessing.",
  },
  {
    id: "limitations",
    title: "Limitations and troubleshooting",
    keywords: ["batasan", "limitation", "tidak bisa", "error", "gagal", "lambat", "slow", "timeout", "kuota", "quota", "rate limit", "429", "kesulitan", "masalah", "problem", "troubleshoot", "verifikasi", "resmi", "official"],
    text: "ClearNotice cannot confirm that an announcement is official or authentic; always confirm with the issuer. AI providers are free tiers, so answers can be slow or temporarily rate-limited ('please retry in a moment'); requests stop after about 50 seconds. Scanned PDFs are not supported. The analysis is stored in this browser only, and saved documents, conversations and memories belong to this browser session. If an answer seems wrong, use the feedback buttons on the answer.",
  },
];

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);

/**
 * Sections relevant to the question, best first; empty when nothing matches well enough.
 * A multi-word keyword or "clearnotice" counts 3, a single word 1; a section needs 3 points, so a
 * generic word ("fungsi", "error") alone never pulls application documentation into an unrelated answer.
 */
export function selectAppKnowledge(question: string, limit = 2): KnowledgeSection[] {
  const lower = question.toLowerCase();
  const questionWords = new Set(words(question));
  return APP_KNOWLEDGE
    .map((section) => {
      const score = section.keywords.reduce((sum, keyword) => {
        if (keyword.includes(" ")) return sum + (lower.includes(keyword) ? 3 : 0);
        if (!questionWords.has(keyword)) return sum;
        return sum + (keyword === "clearnotice" ? 3 : 1);
      }, 0);
      return { section, score };
    })
    .filter((item) => item.score >= 3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => item.section);
}
