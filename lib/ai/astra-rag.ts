import { GoogleGenAI } from "@google/genai";
import type { DocumentChunk } from "@/lib/documents/types";
import { astraConnectionDiagnostic, astraDataApiErrorCode, astraHttpDiagnostic, geminiEmbeddingDiagnostic, type RetrievalDiagnostic } from "@/lib/ai/retrieval-diagnostics";

const VECTOR_DIMENSION = 3072;
const EMBEDDING_MODEL = "gemini-embedding-001";
const DEFAULT_KEYSPACE = "default_keyspace";
const DEFAULT_COLLECTION = "clear_notice_documents";
const RESULT_LIMIT = 12;
const REQUEST_TIMEOUT_MS = 20_000;

export class AstraRagError extends Error {
  constructor(
    message: string,
    public readonly category: "configuration" | "embedding_failure" | "retrieval_failure",
    public readonly status: number,
    /** Sanitized details for the diagnostic gate; never contains raw messages or secrets. */
    public readonly diagnostic?: RetrievalDiagnostic,
  ) {
    super(message);
    this.name = "AstraRagError";
  }
}

function getAstraConfig() {
  const endpoint = process.env.ASTRA_DB_API_ENDPOINT?.trim().replace(/\/+$/, "");
  const token = process.env.ASTRA_DB_APPLICATION_TOKEN?.trim();
  const keyspace = process.env.ASTRA_DB_KEYSPACE?.trim() || DEFAULT_KEYSPACE;
  const collection = process.env.ASTRA_DB_COLLECTION?.trim() || DEFAULT_COLLECTION;
  if (!endpoint || !token) {
    throw new AstraRagError(
      "Astra DB is not configured. Set ASTRA_DB_API_ENDPOINT and ASTRA_DB_APPLICATION_TOKEN on the server.",
      "configuration",
      503,
      { source: "astra", stage: "astra_configuration", category: "not_configured" },
    );
  }
  let parsed: URL;
  try { parsed = new URL(endpoint); } catch {
    throw new AstraRagError("ASTRA_DB_API_ENDPOINT is not a valid URL.", "configuration", 503, { source: "astra", stage: "astra_configuration", category: "invalid_endpoint_url" });
  }
  if (parsed.protocol !== "https:") {
    throw new AstraRagError("ASTRA_DB_API_ENDPOINT must use HTTPS.", "configuration", 503, { source: "astra", stage: "astra_configuration", category: "endpoint_not_https" });
  }
  return { endpoint, token, keyspace, collection };
}

async function embedQuery(question: string): Promise<number[]> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new AstraRagError("GEMINI_API_KEY is required to create Astra DB search embeddings.", "configuration", 503, { source: "astra", stage: "gemini_embedding", category: "not_configured" });
  try {
    const client = new GoogleGenAI({ apiKey });
    const response = await client.models.embedContent({
      model: EMBEDDING_MODEL,
      contents: question,
      config: { taskType: "RETRIEVAL_QUERY", outputDimensionality: VECTOR_DIMENSION },
    });
    const values = response.embeddings?.[0]?.values;
    if (!values || values.length !== VECTOR_DIMENSION || values.some((value) => !Number.isFinite(value))) {
      throw Object.assign(new Error("Embedding response dimension mismatch."), { name: "EmbeddingDimensionMismatch" });
    }
    return values;
  } catch (error) {
    const diagnostic: RetrievalDiagnostic = error instanceof Error && error.name === "EmbeddingDimensionMismatch"
      ? { source: "astra", stage: "gemini_embedding", category: "dimension_mismatch" }
      : geminiEmbeddingDiagnostic(error);
    throw new AstraRagError("Gemini could not create a valid 3072-dimensional search embedding.", "embedding_failure", 502, diagnostic);
  }
}

function fileNameFromMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== "object") return "ClearNotice knowledge base";
  const filePath = (metadata as Record<string, unknown>).file_path;
  if (typeof filePath !== "string" || !filePath.trim()) return "ClearNotice knowledge base";
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || "ClearNotice knowledge base";
}

function toChunk(document: unknown): DocumentChunk | undefined {
  if (!document || typeof document !== "object") return undefined;
  const record = document as Record<string, unknown>;
  const id = typeof record._id === "string" ? record._id : undefined;
  const text = typeof record.page_content === "string" ? record.page_content.trim() : "";
  if (!id || !text) return undefined;
  const metadata = record.metadata;
  const documentName = fileNameFromMetadata(metadata);
  const filePath = metadata && typeof metadata === "object" && typeof (metadata as Record<string, unknown>).file_path === "string"
    ? String((metadata as Record<string, unknown>).file_path)
    : documentName;
  return {
    documentId: `astra:${id}`,
    documentName,
    chunkId: `astra:${id}`,
    text,
    pageNumber: null,
    // Astra records expose only this chunk's page_content; don't claim access to a larger source file.
    sourceText: text,
    retrievalScore: typeof record.$similarity === "number" ? record.$similarity : 0,
  };
}

export async function retrieveAstraChunks(question: string, fetchImpl: typeof fetch = fetch): Promise<DocumentChunk[]> {
  const config = getAstraConfig();
  const vector = await embedQuery(question);
  const url = `${config.endpoint}/api/json/v1/${encodeURIComponent(config.keyspace)}/${encodeURIComponent(config.collection)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { Token: config.token, "Content-Type": "application/json" },
      body: JSON.stringify({
        find: {
          sort: { $vector: vector },
          projection: { page_content: 1, metadata: 1 },
          options: { limit: RESULT_LIMIT, includeSimilarity: true },
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    throw new AstraRagError("Could not connect to Astra DB from the application server.", "retrieval_failure", 503, astraConnectionDiagnostic(error));
  }
  if (!response.ok) {
    throw new AstraRagError(`Astra DB rejected the retrieval request (HTTP ${response.status}). Check the server-side Astra token, endpoint, and collection permissions.`, "retrieval_failure", response.status === 401 || response.status === 403 ? 503 : 502, astraHttpDiagnostic(response.status));
  }
  let payload: unknown;
  try { payload = await response.json(); } catch {
    throw new AstraRagError("Astra DB returned an unreadable retrieval response.", "retrieval_failure", 502, { source: "astra", stage: "astra_response", category: "non_json_response", httpStatus: response.status });
  }
  const data = payload && typeof payload === "object" && "data" in payload ? (payload as { data?: unknown }).data : undefined;
  const documents = data && typeof data === "object" && "documents" in data ? (data as { documents?: unknown }).documents : undefined;
  if (!Array.isArray(documents)) {
    const dataApiErrorCode = astraDataApiErrorCode(payload);
    throw new AstraRagError("Astra DB returned no document list for the vector query.", "retrieval_failure", 502, dataApiErrorCode
      ? { source: "astra", stage: "astra_data_api", category: "data_api_error", errorCode: dataApiErrorCode, httpStatus: response.status }
      : { source: "astra", stage: "astra_response", category: "missing_document_list", httpStatus: response.status });
  }
  return documents.map(toChunk).filter((chunk): chunk is DocumentChunk => Boolean(chunk));
}
