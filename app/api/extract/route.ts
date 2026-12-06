import { NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { withApiRequest } from "@/lib/sentry-api";
import { extractFile } from "@/lib/documents/extract-file";

/** The analysis pipeline's limit (one analysis run); the Document Library accepts longer documents. */
const MAX_ANALYSIS_CHARS = 120_000;

async function extractRequest(request: Request) {
  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return NextResponse.json({ error: "Upload could not be read. Choose a PDF, DOCX, or TXT file." }, { status: 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a document to upload." }, { status: 400 });

  const extracted = await extractFile(file, MAX_ANALYSIS_CHARS);
  if (!extracted.ok) {
    if (extracted.unexpected) {
      Sentry.getIsolationScope().setTag("failure_kind", "document_extraction_failure");
      Sentry.captureException(new Error("Unexpected document extraction failure"));
    }
    return NextResponse.json({ error: extracted.error.replace("character limit", "character analysis limit") }, { status: extracted.status });
  }
  return NextResponse.json({
    source: extracted.source,
    paragraphPages: extracted.paragraphPages,
    fileName: file.name,
    fileType: extracted.extension.toUpperCase(),
    fileSize: file.size,
    paragraphCount: extracted.paragraphCount,
  });
}

export function POST(request: Request) {
  return withApiRequest(request, "/api/extract", () => extractRequest(request));
}
