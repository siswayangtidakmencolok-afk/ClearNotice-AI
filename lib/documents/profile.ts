/**
 * Document profiles for Compare Documents: metadata plus a short description read from the opening of
 * the extracted text. No AI call, no full-text comparison; every description line is text found in the
 * document, so nothing is invented.
 */
export type ProfileInput = {
  id: string; name: string; fileType: string; createdAt: string; chunkCount: number;
  file: { sizeBytes: number; mimeType: string; pageCount: number | null } | null;
  wordCount: number; charCount: number;
  opening: string;
};

export type DocumentProfile = {
  id: string; name: string; fileType: string; createdAt: string;
  sizeBytes: number | null; pageCount: number | null; wordCount: number; charCount: number; passages: number;
  /** The document's own title line, when its opening has one. */
  title: string | null;
  /** Kind of document, from words in its title and opening (e.g. "Guidelines", "Announcement"); null if unclear. */
  kind: string | null;
  /** First descriptive paragraph of the document, shortened; null if none was found. */
  purpose: string | null;
  /** Section headings found in the opening, in order. */
  headings: string[];
  /** True when the opening read is shorter than the whole text: the profile describes its beginning only. */
  partial: boolean;
};

const KINDS: Array<[RegExp, string]> = [
  [/\b(panduan|pedoman|guideline|guidelines|guide|handbook|juknis|petunjuk teknis)\b/i, "Guidelines"],
  [/\b(pengumuman|announcement|notice|pemberitahuan)\b/i, "Announcement"],
  [/\b(beasiswa|scholarship)\b/i, "Scholarship"],
  [/\b(hibah|grant|pendanaan|funding)\b/i, "Grant"],
  [/\b(kompetisi|lomba|challenge|competition|hackathon|olimpiade)\b/i, "Competition"],
  [/\b(lowongan|rekrutmen|recruitment|vacancy|job)\b/i, "Recruitment"],
  [/\b(kontrak|perjanjian|agreement|contract)\b/i, "Agreement"],
  [/\b(surat edaran|surat keputusan|surat|letter|memo)\b/i, "Letter"],
  [/\b(kebijakan|policy|peraturan|regulation)\b/i, "Policy"],
  [/\b(formulir|form|template)\b/i, "Form"],
  [/\b(laporan|report)\b/i, "Report"],
];

const shorten = (text: string, max: number) => text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, "")}…`;
const isHeading = (paragraph: string) => paragraph.length <= 90 && !/[.!?:;,]$/.test(paragraph)
  && (/^(\d+(\.\d+)*\.?|[IVX]+\.|bab\s+\w+|bagian\s+\w+|section\s+\w+)\s+\S/i.test(paragraph) || (/\p{L}/u.test(paragraph) && paragraph === paragraph.toUpperCase() && paragraph.length >= 4));

export function buildProfile(input: ProfileInput): DocumentProfile {
  const paragraphs = input.opening.split(/\n\s*\n/).map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean);
  const first = paragraphs[0] ?? "";
  const title = first && first.length <= 160 && !first.includes(" | ") ? first : null;
  const descriptive = paragraphs.find((paragraph) => paragraph !== title && paragraph.length >= 80 && !paragraph.includes(" | ") && !isHeading(paragraph));
  const headings = paragraphs.filter((paragraph) => paragraph !== title && isHeading(paragraph)).slice(0, 6).map((heading) => shorten(heading, 80));
  const kindSource = `${input.name} ${title ?? ""} ${paragraphs.slice(0, 4).join(" ")}`;
  const kind = KINDS.find(([pattern]) => pattern.test(kindSource))?.[1] ?? null;
  return {
    id: input.id, name: input.name, fileType: input.fileType, createdAt: input.createdAt,
    sizeBytes: input.file?.sizeBytes ?? null, pageCount: input.file?.pageCount ?? null,
    wordCount: input.wordCount,
    charCount: input.charCount, passages: input.chunkCount,
    title, kind, purpose: descriptive ? shorten(descriptive, 320) : null, headings,
    partial: input.opening.length < input.charCount,
  };
}

const ratio = (a: number, b: number) => Math.max(a, b) / Math.max(1, Math.min(a, b));
const formatBytes = (bytes: number) => bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Plain statements about how the profiles differ (length, size, pages, format, kind, upload date). */
export function profileDifferences(profiles: DocumentProfile[]): string[] {
  if (profiles.length < 2) return [];
  const out: string[] = [];
  const byLength = [...profiles].sort((a, b) => b.charCount - a.charCount);
  const [longest, shortest] = [byLength[0], byLength.at(-1)!];
  if (ratio(longest.charCount, shortest.charCount) >= 1.2) out.push(`“${longest.name}” is the longest text (${longest.charCount.toLocaleString("en-US")} characters, ${longest.passages} passages); “${shortest.name}” is the shortest (${shortest.charCount.toLocaleString("en-US")} characters, ${shortest.passages} passages).`);
  else out.push(`The texts are of similar length (${shortest.charCount.toLocaleString("en-US")}–${longest.charCount.toLocaleString("en-US")} characters).`);
  const sized = profiles.filter((profile) => profile.sizeBytes != null);
  if (sized.length === profiles.length) {
    const bySize = [...sized].sort((a, b) => b.sizeBytes! - a.sizeBytes!);
    if (ratio(bySize[0].sizeBytes!, bySize.at(-1)!.sizeBytes!) >= 1.2) out.push(`“${bySize[0].name}” is the largest file (${formatBytes(bySize[0].sizeBytes!)}); “${bySize.at(-1)!.name}” is the smallest (${formatBytes(bySize.at(-1)!.sizeBytes!)}).`);
  }
  const paged = profiles.filter((profile) => profile.pageCount != null);
  if (paged.length >= 2) {
    const byPages = [...paged].sort((a, b) => b.pageCount! - a.pageCount!);
    if (byPages[0].pageCount !== byPages.at(-1)!.pageCount) out.push(`Page counts differ: ${byPages.map((profile) => `“${profile.name}” ${profile.pageCount}`).join(", ")}.`);
  }
  const formats = new Set(profiles.map((profile) => profile.fileType));
  if (formats.size > 1) out.push(`Formats differ: ${profiles.map((profile) => `“${profile.name}” is ${profile.fileType}`).join(", ")}.`);
  const kinds = new Set(profiles.map((profile) => profile.kind ?? "unclear"));
  if (kinds.size > 1) out.push(`From their titles and openings they appear to be different kinds of document: ${profiles.map((profile) => `“${profile.name}”: ${profile.kind ?? "not clear from the opening"}`).join("; ")}.`);
  else if (profiles[0].kind) out.push(`All appear to be the same kind of document (${profiles[0].kind}), judging from their titles and openings.`);
  const byDate = [...profiles].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  out.push(`“${byDate[0].name}” was uploaded first; “${byDate.at(-1)!.name}” most recently.`);
  return out;
}
