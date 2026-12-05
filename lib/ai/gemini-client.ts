import { GoogleGenAI } from "@google/genai";

/**
 * How the "gemini" provider reaches Google: the Gemini Developer API with GEMINI_API_KEY, or Vertex AI
 * with Google Application Default Credentials (ADC). Same SDK (@google/genai), models, prompt, response
 * schema and result handling; only the client's endpoint and authentication differ.
 *
 * Vertex AI is used when GOOGLE_GENAI_USE_VERTEXAI is "true" (or "1") and GOOGLE_CLOUD_PROJECT is set;
 * GOOGLE_CLOUD_LOCATION defaults to "global". Credentials come from ADC only (locally
 * `gcloud auth application-default login`, or GOOGLE_APPLICATION_CREDENTIALS pointing to a key file
 * outside the repository); nothing is read from or written to source code.
 */
export type GeminiBackend =
  | { kind: "vertex"; project: string; location: string }
  | { kind: "api-key"; apiKey: string };

type Env = Record<string, string | undefined>;

export function geminiBackend(env: Env = process.env): GeminiBackend | undefined {
  const vertex = /^(true|1)$/i.test(env.GOOGLE_GENAI_USE_VERTEXAI?.trim() ?? "");
  const project = env.GOOGLE_CLOUD_PROJECT?.trim();
  if (vertex && project) return { kind: "vertex", project, location: env.GOOGLE_CLOUD_LOCATION?.trim() || "global" };
  // Vertex AI requested without a project: not configured, rather than silently using the API key.
  if (vertex) return undefined;
  const apiKey = env.GEMINI_API_KEY?.trim();
  return apiKey ? { kind: "api-key", apiKey } : undefined;
}

export const isGeminiConfigured = (env: Env = process.env) => geminiBackend(env) !== undefined;

/** A client for the configured backend; undefined when neither backend is configured. */
export function createGeminiClient(env: Env = process.env): GoogleGenAI | undefined {
  const backend = geminiBackend(env);
  if (!backend) return undefined;
  return backend.kind === "vertex"
    ? new GoogleGenAI({ vertexai: true, project: backend.project, location: backend.location })
    : new GoogleGenAI({ vertexai: false, apiKey: backend.apiKey });
}
