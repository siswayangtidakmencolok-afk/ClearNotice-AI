/**
 * Document conversations in Activity History, stored in the existing message columns (no schema change):
 * mode "documents", and the `basis` string list carries "document:<id>" entries for the selected documents
 * and "citation:<json>" entries for each verified citation. Older messages (plain basis strings, other
 * modes) read as before.
 */
export const DOCUMENT_MODE = "documents";

export type StoredCitation = { chunkId: string; quote: string; documentId?: string; documentName?: string; pageNumber?: number | null };
/** `feedback`: a user message that is feedback on the previous answer (stored as a "kind:feedback" basis entry). */
export type DocumentTurn = { role: "user" | "assistant"; content: string; citations: StoredCitation[]; mode?: string; provider?: string; feedback?: boolean };

const UUID = /^[0-9a-f-]{36}$/i;

export function encodeBasis(documentIds: string[], citations: StoredCitation[] = [], feedback = false): string[] {
  return [
    ...(feedback ? ["kind:feedback"] : []),
    ...documentIds.filter((id) => UUID.test(id)).map((id) => `document:${id}`),
    ...citations.slice(0, 20).map((citation) => `citation:${JSON.stringify({ chunkId: citation.chunkId, quote: citation.quote.slice(0, 1_000), documentId: citation.documentId, documentName: citation.documentName?.slice(0, 240), pageNumber: citation.pageNumber ?? null })}`),
  ];
}

export function decodeBasis(basis: string[] = []) {
  const documentIds: string[] = [];
  const citations: StoredCitation[] = [];
  let feedback = false;
  for (const entry of basis) {
    if (entry === "kind:feedback") feedback = true;
    else if (entry.startsWith("document:") && UUID.test(entry.slice(9))) documentIds.push(entry.slice(9));
    else if (entry.startsWith("citation:")) {
      try {
        const value = JSON.parse(entry.slice(9)) as StoredCitation;
        if (typeof value.chunkId === "string" && typeof value.quote === "string") citations.push(value);
      } catch { /* not a citation entry */ }
    }
  }
  return { documentIds, citations, feedback };
}

type HistoryMessage = { role: "user" | "assistant"; content: string; mode?: string; basis?: string[]; provider?: string };

/** A saved conversation as turns, with the documents it was about (from its latest message that names them). */
export function documentConversationFrom(messages: HistoryMessage[]) {
  let documentIds: string[] = [];
  const turns: DocumentTurn[] = messages.map((message) => {
    const decoded = decodeBasis(message.basis);
    if (decoded.documentIds.length) documentIds = decoded.documentIds;
    return { role: message.role, content: message.content, citations: decoded.citations, mode: message.mode, provider: message.provider, ...(decoded.feedback ? { feedback: true } : {}) };
  });
  const isDocument = messages.some((message) => message.mode === DOCUMENT_MODE) && documentIds.length > 0;
  return { isDocument, documentIds, turns };
}
