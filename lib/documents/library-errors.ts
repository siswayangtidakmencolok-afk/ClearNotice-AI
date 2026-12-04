import { neonDiagnostic, type RetrievalDiagnostic } from "../ai/retrieval-diagnostics.ts";

/**
 * Turns a document-library storage failure into a fixed category and a user-facing message.
 * Only symbolic values are returned or logged (category, error name, SQLSTATE or network code):
 * never the driver's message, the connection string, the host, or document text.
 */
export type LibraryFailureCategory =
  | "not_configured"
  | "invalid_connection_string"
  | "authentication"
  | "schema_missing"
  | "connection"
  | "query_failed";

const MESSAGES: Record<LibraryFailureCategory, string> = {
  not_configured: "Document library is not configured on this server: DATABASE_URL is not set.",
  invalid_connection_string: "Document library is unavailable: the server's database address (DATABASE_URL) is not a valid connection string.",
  authentication: "Document library is unavailable: the database rejected the server's credentials. Update DATABASE_URL with the current connection string.",
  schema_missing: "Document library is unavailable: its database tables are missing. Apply the migration in db/migrations.",
  connection: "Document library is unavailable: the database could not be reached. Try again shortly.",
  query_failed: "Document library is unavailable: the database request failed.",
};

export type LibraryFailure = {
  category: LibraryFailureCategory;
  error: string;
  /** Symbolic details for logs only. */
  diagnostic: RetrievalDiagnostic;
};

export function libraryFailure(error: unknown, configured = Boolean(process.env.DATABASE_URL?.trim())): LibraryFailure {
  const diagnostic = neonDiagnostic(error, configured);
  const category: LibraryFailureCategory =
    diagnostic.stage === "neon_configuration" ? (diagnostic.category === "invalid_connection_string" ? "invalid_connection_string" : "not_configured")
      : diagnostic.stage === "neon_authentication" ? "authentication"
        : diagnostic.stage === "neon_schema" ? "schema_missing"
          // A NeonDbError means the database answered, so it was reachable: an unclassified server error.
          : diagnostic.stage === "neon_connection" && diagnostic.errorName !== "NeonDbError" ? "connection"
            : "query_failed";
  return { category, error: MESSAGES[category], diagnostic };
}

/** One structured log line per failure: request id, operation, category and symbolic codes only. */
export function logLibraryFailure(requestId: string, operation: string, failure: LibraryFailure) {
  const { errorName, errorCode, httpStatus } = failure.diagnostic;
  console.warn("[Document library failure]", JSON.stringify({ requestId, operation, category: failure.category, errorName, errorCode, httpStatus }));
}
