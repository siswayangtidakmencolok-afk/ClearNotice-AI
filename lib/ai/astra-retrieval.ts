import { embedQuery } from "@/lib/ai/embeddings";
import type { DocumentChunk } from "@/lib/documents/types";

const DEFAULT_LIMIT = 6;
const MAX_LIMIT = 10;
const REQUEST_TIMEOUT_MS = 20_000;

type AstraDocument = {
  _id?: string | { $uuid?: string };
  page_content?: string;
  metadata?: Record<string, unknown>;
  $similarity?: number;
};

type AstraFindResponse = {
  data?: {
    documents?: AstraDocument[];
  };
  errors?: Array<{ message?: string }>;
};

function getAstraConfig() {
  const endpoint = process.env.ASTRA_DB_API_ENDPOINT?.trim().replace(/\/+$/, "");
  const token = process.env.ASTRA_DB_APPLICATION_TOKEN?.trim();
  const keyspace = process.env.ASTRA_DB_KEYSPACE?.trim();
  const collection = process.env.ASTRA_DB_COLLECTION?.trim();

  if (!endpoint || !token || !keyspace || !collection) {
    throw new Error("Astra DB is not configured. Check the ASTRA_DB environment variables.");
  }

  return {
    url: `${endpoint}/api/json/v1/${encodeURIComponent(keyspace)}/${encodeURIComponent(collection)}`,
    token,
  };
}

function getDocumentId(id: AstraDocument["_id"]): string {
  if (typeof id === "string") return id;
  if (id && typeof id === "object" && typeof id.$uuid === "string") {
    return id.$uuid;
  }
  return "unknown";
}

function getDocumentName(metadata: Record<string, unknown>): string {
  const path =
    typeof metadata.file_path === "string"
      ? metadata.file_path
      : typeof metadata.source === "string"
        ? metadata.source
        : "Knowledge base";

  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? "Knowledge base";
}

function toDocumentChunk(document: AstraDocument): DocumentChunk | null {
  const content = document.page_content?.trim();

  if (!content) return null;

  const metadata = document.metadata ?? {};
  const id = getDocumentId(document._id);
  const pageValue = metadata.page;

  const pageNumber =
    typeof pageValue === "number" && Number.isInteger(pageValue)
      ? pageValue
      : null;

  return {
    documentId: id,
    documentName: getDocumentName(metadata),
    chunkId: id,
    text: content,
    pageNumber,
    sourceText: content,
    retrievalScore:
      typeof document.$similarity === "number" &&
      Number.isFinite(document.$similarity)
        ? document.$similarity
        : 0,
  };
}

export async function retrieveAstraChunks(
  question: string,
  limit = DEFAULT_LIMIT,
  timeouts: { embeddingMs?: number; requestMs?: () => number } = {},
): Promise<DocumentChunk[]> {
  const safeLimit = Math.max(1, Math.min(Math.floor(limit), MAX_LIMIT));
  const { url, token } = getAstraConfig();

  const vector = await embedQuery(question, timeouts.embeddingMs);

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Token: token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      find: {
        sort: {
          $vector: vector,
        },
        projection: {
          page_content: true,
          metadata: true,
        },
        options: {
          limit: safeLimit,
          includeSimilarity: true,
        },
      },
    }),
    // Evaluated after embedding so the Astra request only gets the time that is actually left.
    signal: AbortSignal.timeout(timeouts.requestMs?.() ?? REQUEST_TIMEOUT_MS),
    cache: "no-store",
  });

  if (!response.ok) {
    // Do not include the token or request headers in error messages.
    throw new Error(`Astra DB retrieval failed with HTTP ${response.status}.`);
  }

  const result = (await response.json()) as AstraFindResponse;

  if (result.errors?.length) {
    throw new Error("Astra DB returned a retrieval error.");
  }

  const documents = result.data?.documents;

  if (!Array.isArray(documents)) {
    throw new Error("Astra DB returned an invalid documents response.");
  }

  return documents
    .map(toDocumentChunk)
    .filter((chunk): chunk is DocumentChunk => chunk !== null);
}
