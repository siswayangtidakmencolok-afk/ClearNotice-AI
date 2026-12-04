/**
 * Content for the About page. Every link, project and quote shown on the page comes from here.
 *
 * Rules: describe only implemented ClearNotice behaviour, never fabricate URLs. A link whose `url`
 * is null is rendered as "not configured yet" (no anchor), so it can never become a broken link.
 */

export type Capability = { title: string; description: string; icon: "announcement" | "summary" | "translation" | "navigator" | "source" | "library"; href: string };

export const capabilities: Capability[] = [
  {
    title: "Announcement Analysis",
    icon: "announcement",
    href: "/",
    description: "Paste text or upload a PDF, DOCX or TXT announcement and get a structured brief: key facts, dates, eligibility, requirements, costs, contacts, actions and warnings.",
  },
  {
    title: "Text Summarization",
    icon: "summary",
    href: "/analysis-brief",
    description: "Each analysis opens with a concise overview and next steps, and every finding is marked supported, needs verification or unknown.",
  },
  {
    title: "Text Translation",
    icon: "translation",
    href: "/analysis-brief",
    description: "When the source is written in another language, the brief includes a translation summary alongside the findings.",
  },
  {
    title: "ClearNotice Navigator",
    icon: "navigator",
    href: "/assistant",
    description: "Ask questions about the current announcement, your saved documents or how ClearNotice works. Answers cite source passages and say when the source does not state something.",
  },
  {
    title: "Source Document",
    icon: "source",
    href: "/source-document",
    description: "Read the full source text with the passages used as evidence highlighted, switch to a clean view, and search inside the document.",
  },
  {
    title: "Document Library",
    icon: "library",
    href: "/documents",
    description: "Save extracted documents with a searchable text index, then ask questions or compare evidence across several documents.",
  },
];

/**
 * Technical architecture for the About page's left panel. This is the only place the stack is
 * described: update it here when a provider, database or step changes. Every entry was checked
 * against lib/ai, lib/documents and package.json (2026-12-02); `status` must stay honest.
 */
export type ArchitectureCategory = "ai-provider" | "database" | "framework" | "rag-step" | "note";
export type ArchitectureStatus = "active" | "optional" | "not-integrated";

export type ArchitectureItem = {
  id: string;
  name: string;
  description: string;
  category: ArchitectureCategory;
  /** "active" when omitted. "optional" = used only when its environment configuration is present. */
  status?: ArchitectureStatus;
};

export const aiProviders: ArchitectureItem[] = [
  { id: "ariaseta", name: "Ariaseta", category: "ai-provider", status: "optional", description: "OpenAI-compatible router (qwen3.7-plus); first in the default order for analysis and Navigator answers when its key is configured." },
  { id: "gemini", name: "Google Gemini", category: "ai-provider", description: "Model for announcement analysis and Navigator answers; next in the default order after Ariaseta." },
  { id: "groq", name: "Groq", category: "ai-provider", description: "Fallback (openai/gpt-oss-20b) for analysis and Navigator answers." },
  { id: "cloudflare", name: "Cloudflare Workers AI", category: "ai-provider", description: "Analysis fallback (Mistral Small 3.1) after Groq." },
  { id: "openrouter", name: "OpenRouter", category: "ai-provider", description: "Last analysis fallback and Navigator fallback, free models only." },
];

export const database: ArchitectureItem[] = [
  { id: "astra", name: "Astra DB", category: "database", description: "Main knowledge store: shared knowledge base with vector search for retrieval." },
  { id: "neon", name: "Neon PostgreSQL", category: "database", description: "Supporting database: Document Library files and their searchable text chunks." },
];

export const frameworks: ArchitectureItem[] = [
  { id: "nextjs", name: "Next.js", category: "framework", description: "App Router for pages and server API routes." },
  { id: "typescript", name: "TypeScript", category: "framework", description: "Typed code across the client, server and AI pipeline." },
  { id: "tailwind", name: "Tailwind CSS", category: "framework", description: "Styling and the ClearNotice design tokens." },
];

/** How the Navigator answers a question (lib/ai/chat-pipeline.ts), in order. */
export const ragWorkflow: ArchitectureItem[] = [
  { id: "question", name: "Question & context", category: "rag-step", description: "The message, recent turns and the active analysis are resolved into one retrieval query." },
  { id: "embedding", name: "Gemini Embeddings", category: "rag-step", description: "gemini-embedding-001 turns the query into a vector." },
  { id: "retrieval", name: "Retrieval", category: "rag-step", description: "Astra DB vector search (shared knowledge) and Neon text search (your documents) run in parallel." },
  { id: "context", name: "Context processing", category: "rag-step", description: "Passages are reranked, the document under discussion comes first, and the best become numbered references." },
  { id: "prompt", name: "Prompt", category: "rag-step", description: "The Navigator prompt combines references, ClearNotice's own app knowledge and a conversation summary." },
  { id: "inference", name: "Model inference", category: "rag-step", description: "Gemini answers, with OpenRouter as fallback. General questions without passages go to a Langflow flow when one is configured." },
  { id: "response", name: "Response generation", category: "rag-step", description: "The answer cites its sources and says plainly when the sources do not state something." },
];

export const technicalNotes: ArchitectureItem[] = [
  { id: "langflow", name: "Langflow", category: "note", status: "optional", description: "Hosts a flow for general questions that need no source passages; used only when its environment settings are present, otherwise Gemini answers." },
  { id: "grok", name: "Grok vs Groq", category: "note", description: "The integrated fallback is Groq (groq.com, OpenAI-compatible API). Grok, xAI's model, is not used." },
];

/** Groups in the order the left panel shows them; the RAG workflow and notes render after these. */
export const architectureGroups: Array<{ id: string; title: string; items: ArchitectureItem[] }> = [
  { id: "providers", title: "AI providers", items: aiProviders },
  { id: "database", title: "Databases", items: database },
  { id: "frameworks", title: "Framework", items: frameworks },
];

export const developer = {
  name: "Fhazwan Athar Ramadhan",
  age: "18+",
  location: "Jakarta, Indonesia",
  descriptor: "Software Engineer • Cloud & AI",
  photo: "/images/profile_face.png",
  signature: "/images/tanda-tangan.png",
  /** Intrinsic size of the signature image, used only to keep its aspect ratio. */
  signatureSize: { width: 1600, height: 1238 },
  skills: ["IT", "Software Engineer", "Cloud Engineer", "AI/ML Engineer", "Vibe Coder", "Problem Solver"],
};

export type SocialLink = { id: "github" | "linkedin" | "instagram" | "x" | "discord" | "email"; label: string; url: string | null };

/** Set each `url` to the real profile address (or `mailto:` for email) to activate it. */
export const socialLinks: SocialLink[] = [
  { id: "github", label: "GitHub", url: "https://github.com/siswayangtidakmencolok-afk" },
  { id: "linkedin", label: "LinkedIn", url: "https://www.linkedin.com/in/fhazwan26092008" },
  { id: "instagram", label: "Instagram", url: "https://www.instagram.com/f.zvvn_/" },
  { id: "x", label: "X", url: "https://www.x.com/Fhazwan_Athar26" },
  { id: "discord", label: "Discord", url: "https://discord.com/channels/@zxyninety" },
  { id: "email", label: "Email", url: "mailto:siswayangtidakmencolok@email.com" },
];

export type ProjectSymbol = "clearnotice" | "hexagon" | "circle-lens" | "triangle" | "square" | "flower";

export type ProjectLink = {
  id: string;
  name: string;
  description?: string;
  symbol: ProjectSymbol;
  /** Internal path ("/...") or full https URL; null = not configured yet. */
  url: string | null;
  /** Desktop/tablet placement inside the Project Links area, in percent of its width/height. */
  position: { left: number; top: number; rotate: number };
};

/**
 * Exactly six widgets, placed around the centred "Project Links" heading (heading occupies the
 * middle band; widgets sit above, beside and below it). Only ClearNotice has a known address: this app.
 */
export const projects: ProjectLink[] = [
  // Placement follows the hand-drawn reference: three staggered above the heading, three below it.
  { id: "clearnotice", name: "ClearNotice AI", description: "Announcement intelligence workspace", symbol: "clearnotice", url: "/", position: { left: 3, top: 13, rotate: 7 } },
  { id: "smartnutrition", name: "SMANU SmartNutrition", symbol: "circle-lens", url: "https://smanu-smart-nutrition.vercel.app/", position: { left: 68, top: 0, rotate: 25 } },
  { id: "circulens", name: "CircuLens", symbol: "circle-lens", url: null, position: { left: 64, top: 67, rotate: -8 } },
  {
  id: "webfrieren",
  name: "web frieren fanmade",
  description: "website buatan fans terkait anime frieren",
  symbol: "flower",
  url: "https://siswayangtidakmencolok-afk.github.io/website-frieren/",
  position: { left: 17, top: 78, rotate: 2 },
},
  {
  id: "systemsolarSystemSola",
  name: "Solar System 3D",
  description: "website simulasi tata surya 3D",
  symbol: "triangle",
  url: "https://globe3d-byfhaz.netlify.app/",
  position: { left: 79, top: 38, rotate: -4 },
},
  {
  id: "worldclockandtimer",
  name: "World Clock and Timer",
  description: "website jam dunia dan timer",
  symbol: "hexagon",
  url: "https://worldclockandtimer.netlify.app/",
  position: { left: 62, top: 18, rotate: 10 },
},
  {
  id: "streetfoods",
  name: "StreetFoods",
  description: "website pemesanan makanan",
  symbol: "square",
  url: "https://app-pemesananmakanan.vercel.app/",
  position: { left: 20, top: 30, rotate: -4 },
},
];

/** A sketch placement not yet filled by a real project: same position fields as ProjectLink, plus its mark. */
export type ReservedProjectPosition = ProjectLink["position"] & { symbol: ProjectSymbol };

/**
 * The sketch's remaining three placements. Until a real project fills one, it shows only a faint
 * geometric mark (decorative: not a link, not draggable, hidden on mobile). To add a project, move
 * its position into `projects` above with a real name and URL, and remove it here.
 */
export const reservedProjectPositions: ReservedProjectPosition[] = [
  { left: 17, top: 58, rotate: 2, symbol: "hexagon" },
  { left: 60, top: 62, rotate: -2, symbol: "triangle" },
  { left: 37, top: 81, rotate: 1, symbol: "square" },
];

/** Original short lines written for this page (no attribution to anyone else). */
export const quotes: string[] = [
  "Curiosity is the first line of code in every good project.",
  "Learn a little every day; the compound interest is enormous.",
  "A problem understood clearly is already half solved.",
  "Build it, test it, learn from it, then build it better.",
  "Good technology quietly gives people back their time.",
  "The future is written by people who keep showing up to learn.",
  "Every bug is a lesson that arrived early.",
  "Simple tools, used with care, solve surprisingly hard problems.",
  "Ship small, listen closely, improve continuously.",
  "Asking a better question is often the real breakthrough.",
];
