"use client";

import { createContext, useContext, useState, useEffect, useRef, type ReactNode } from "react";
import {
  canonicalNsigAnnouncement,
  canonicalNsigAnalysis,
  analyzePrototype,
} from "./demo-analysis";
import type { PrototypeAnalysis } from "./types";
import { readJsonResponse } from "@/lib/read-json-response";
import { analyzeInParts, sourceProblem, type PartResultCache, type PartsProgress } from "@/lib/analysis/run-parts";
import { newAnalysisRunId } from "@/lib/analysis/run-id";

const STORAGE_KEY = "clearnotice_investigation_state_v2";
/**
 * Longest a history write may take. It is not part of the analysis, so it is abandoned rather than
 * left to hang; the result is already on screen either way.
 */
const HISTORY_SAVE_TIMEOUT_MS = 8_000;

type AnnouncementContextValue = {
  source: string;
  paragraphPages: Array<number | null>;
  uploadedFile: { name: string; type: string; size: number } | null;
  isDemo: boolean;
  consentToOpenRouter: boolean;
  setConsentToOpenRouter: (value: boolean) => void;
  consentToAI: boolean;
  setConsentToAI: (value: boolean) => void;
  isEditing: boolean;
  analysis: PrototypeAnalysis | null;
  isLoading: boolean;
  /** Large documents: which stage the analysis is in and how many parts are done. */
  progress: PartsProgress | null;
  isExtracting: boolean;
  error: string | null;
  activeEvidenceId: string | null;
  copyMessage: string | null;
  changeSource: (value: string) => void;
  loadDemo: () => void;
  loadDemoAndAnalyze: () => void;
  loadCanonicalDemo: () => void;
  startNewInvestigation: () => void;
  clearSource: () => void;
  prepareBrief: () => Promise<void>;
  uploadDocument: (file: File) => Promise<void>;
  startEditing: () => void;
  setActiveEvidenceId: (id: string | null) => void;
  copyText: (text: string, id: string) => Promise<void>;
};

const AnnouncementContext = createContext<AnnouncementContextValue | null>(null);

export function AnnouncementProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState(canonicalNsigAnnouncement);
  const [paragraphPages, setParagraphPages] = useState<Array<number | null>>([]);
  const [uploadedFile, setUploadedFile] = useState<AnnouncementContextValue["uploadedFile"]>(null);
  const [isDemo, setIsDemo] = useState(true);
  const [consentToOpenRouter, setConsentToOpenRouter] = useState(true);
  const [consentToAI, setConsentToAI] = useState(true);
  const [isEditing, setIsEditing] = useState(false);
  const [analysis, setAnalysis] = useState<PrototypeAnalysis | null>(canonicalNsigAnalysis);
  const [isLoading, setIsLoading] = useState(false);
  const [progress, setProgress] = useState<PartsProgress | null>(null);
  const [isExtracting, setIsExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeEvidenceId, setActiveEvidenceId] = useState<string | null>("E01");
  const [copyMessage, setCopyMessage] = useState<string | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  // Incremented whenever the document changes, so an analysis that finishes after the user switched
  // documents is discarded instead of being shown against the wrong source.
  const documentRunRef = useRef(0);
  const inFlightRunRef = useRef<number | null>(null);
  // The analysis job for the current text: one run id for all of its requests, and the part results
  // that already succeeded, so running the analysis again after a failure only sends what failed (and
  // the merge). Dropped when the text changes and once a result is shown.
  const jobRef = useRef<{ source: string; runId: string; parts: PartResultCache } | null>(null);
  const invalidatePendingAnalysis = () => {
    documentRunRef.current += 1;
    jobRef.current = null;
    setIsLoading(false);
  };

  // Restore investigation from localStorage on initial mount

  useEffect(() => {
    const restoreTimer = window.setTimeout(() => {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          // Restore empty values too, so an empty investigation stays empty.
          if (typeof parsed.source === "string") setSource(parsed.source);
          if (Array.isArray(parsed.paragraphPages)) setParagraphPages(parsed.paragraphPages);
          if ("uploadedFile" in parsed) setUploadedFile(parsed.uploadedFile ?? null);
          if (typeof parsed.isDemo === "boolean") setIsDemo(parsed.isDemo);
          if ("analysis" in parsed) setAnalysis(parsed.analysis ?? null);
          if (typeof parsed.isEditing === "boolean") setIsEditing(parsed.isEditing);
        }
      } catch {
        // Local storage not available or invalid
      } finally {
        setIsHydrated(true);
      }
    }, 0);

    return () => window.clearTimeout(restoreTimer);
  }, []);



  // Save investigation to localStorage
  useEffect(() => {
    if (!isHydrated) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          source,
          paragraphPages,
          uploadedFile,
          isDemo,
          analysis,
          isEditing,
        }),
      );
    } catch {
      // Quota exceeded or private browsing
    }
  }, [source, paragraphPages, uploadedFile, isDemo, analysis, isEditing, isHydrated]);

  const changeSource = (value: string) => {
    invalidatePendingAnalysis();
    setSource(value);
    setParagraphPages([]);
    setUploadedFile(null);
    setIsDemo(false);
    setAnalysis(null);
    setActiveEvidenceId(null);
    setError(null);
    setIsEditing(true);
  };

  const loadCanonicalDemo = () => {
    invalidatePendingAnalysis();
    setSource(canonicalNsigAnnouncement);
    setParagraphPages([]);
    setUploadedFile({
      name: "NSIG_2026_Announcement_Official_MoECRT.pdf",
      type: "PDF",
      size: 512000,
    });
    setIsDemo(true);
    setAnalysis(canonicalNsigAnalysis);
    setIsEditing(false);
    setActiveEvidenceId("E01");
    setError(null);
    setCopyMessage(null);
  };

  const loadDemo = () => {
    loadCanonicalDemo();
  };

  const loadDemoAndAnalyze = () => {
    loadCanonicalDemo();
  };

  const startNewInvestigation = () => {
    invalidatePendingAnalysis();
    setSource("");
    setParagraphPages([]);
    setUploadedFile(null);
    setIsDemo(false);
    setAnalysis(null);
    setIsEditing(true);
    setActiveEvidenceId(null);
    setError(null);
    setCopyMessage(null);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  const clearSource = () => {
    startNewInvestigation();
  };

  /**
   * Saves a finished analysis to activity history. Never awaited by the analysis flow: the result is
   * shown as soon as it exists, and a slow or unreachable history store can neither hide it behind the
   * progress overlay nor turn it into an error.
   */
  const saveAnalysisHistory = (input: { analysis: PrototypeAnalysis; provider?: string; modelId?: string; source: string }) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HISTORY_SAVE_TIMEOUT_MS);
    const { analysis: result, provider, modelId, source: sourceText } = input;
    void fetch("/api/history/analyses", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: String(result.overview?.subject || sourceText.slice(0, 100)).slice(0, 500),
        summary: result.overview?.summary || "",
        category: result.overview?.category || "",
        provider: provider || "",
        modelId: modelId || "",
        sourceText,
        paragraphPages,
        analysisJson: result,
        qualityStatus: result.quality?.status || "complete",
        coverageParts: result.coverage?.parts || 1,
        coverageFailedParts: result.coverage?.failedParts?.length || 0,
      }),
      signal: controller.signal,
    })
      .then((response) => {
        if (!response.ok) console.warn("[history] Analysis history was not saved", response.status);
      })
      .catch((historyError: unknown) => {
        // History is not part of the analysis: log the reason (never the document) and move on.
        console.warn("[history] Failed to save analysis history:", historyError instanceof Error ? historyError.message : "unknown error");
      })
      .finally(() => clearTimeout(timer));
  };

  const prepareBrief = async () => {
    // Checked before any request: empty text, or text over the limit (nothing is ever cut).
    const problem = sourceProblem(source);
    if (problem) {
      setError(problem);
      return;
    }
    // One analysis per document at a time: a double click must not spend provider quota twice.
    if (inFlightRunRef.current !== null && inFlightRunRef.current === documentRunRef.current) return;

    setIsLoading(true);
    setError(null);

    // The validated sample is shown only for the sample text itself. Any other text — including text
    // that merely mentions the sample programme — is analysed by the real pipeline, so pasted text can
    // never be answered with the canned demo result.
    if (isDemo && source.trim() === canonicalNsigAnnouncement.trim()) {
      setTimeout(() => {
        setAnalysis(canonicalNsigAnalysis);
        setIsEditing(false);
        setIsLoading(false);
      }, 400);
      return;
    }

    const run = ++documentRunRef.current;
    inFlightRunRef.current = run;
    const isCurrentRun = () => run === documentRunRef.current;
    // Clear the previous result so a failed re-run shows its error instead of stale findings.
    setAnalysis(null);
    setActiveEvidenceId(null);

    // Same job while the text is unchanged: same run id, and part results that already succeeded are reused.
    const job = jobRef.current?.source === source ? jobRef.current : { source, runId: newAnalysisRunId(), parts: new Map() as PartResultCache };
    jobRef.current = job;

    try {
      // Every document, pasted or uploaded, short or long, goes through the same pipeline: parts (a short
      // text is one part), then the merge step that maps evidence (lib/analysis/run-parts.ts).
      const merged = await analyzeInParts({
        source,
        paragraphPages,
        cache: job.parts,
        runId: job.runId,
        onProgress: (value) => { if (isCurrentRun()) setProgress(value); },
        isCancelled: () => !isCurrentRun(),
      });
      if (!merged || !isCurrentRun()) return;
      // A result is shown: running the analysis again later starts a fresh job.
      if (jobRef.current === job) jobRef.current = null;
      const analysisResult = merged.analysis as PrototypeAnalysis;
      setAnalysis(analysisResult);
      setIsEditing(false);
      // Recorded after the result is on screen, and never awaited: see saveAnalysisHistory.
      saveAnalysisHistory({ analysis: analysisResult, provider: merged.provider, modelId: merged.modelId, source });
    } catch (caughtError) {
      if (!isCurrentRun()) return;
      // The message only: it never contains document text.
      console.error("[prepareBrief error]", caughtError instanceof Error ? caughtError.message : "unknown error");
      const message = caughtError instanceof Error
        ? caughtError.name === "TimeoutError" || caughtError.name === "AbortError"
          ? "The analysis took too long to finish. Run it again: parts that were already analysed are reused, so only the rest is sent."
          : caughtError.message
        : "The announcement could not be analyzed. Please try again.";
      setError(message);
    } finally {
      if (inFlightRunRef.current === run) inFlightRunRef.current = null;
      if (isCurrentRun()) { setIsLoading(false); setProgress(null); }
    }
  };

  const uploadDocument = async (file: File) => {
    invalidatePendingAnalysis();
    setIsExtracting(true);
    setError(null);
    setAnalysis(null);
    setActiveEvidenceId(null);
    const formData = new FormData();
    formData.set("file", file);
    try {
      const response = await fetch("/api/extract", { method: "POST", body: formData });
      const payload = await readJsonResponse<{
        source?: string;
        paragraphPages?: Array<number | null>;
        fileName?: string;
        fileType?: string;
        fileSize?: number;
      }>(response, "Document extraction failed. Please try again.");
      if (!payload.source || !payload.fileName || !payload.fileType || !payload.fileSize) {
        throw new Error("Document extraction returned an incomplete result. Please try again.");
      }
      setSource(payload.source);
      setParagraphPages(payload.paragraphPages ?? []);
      setUploadedFile({ name: payload.fileName, type: payload.fileType, size: payload.fileSize });
      setIsDemo(false);
      setIsEditing(true);
      setCopyMessage(null);
    } catch (caughtError) {
      setError(caughtError instanceof Error ? caughtError.message : "Document extraction failed. Please try again.");
    } finally {
      setIsExtracting(false);
    }
  };

  const startEditing = () => {
    setIsEditing(true);
  };

  const copyText = async (text: string, id: string) => {
    try {
      const citation = id === "source" ? text : `[${id}] "${text}"`;
      await navigator.clipboard.writeText(citation);
      setCopyMessage(id === "source" ? "Source text copied." : `Citation ${id} copied.`);
    } catch {
      setCopyMessage("Clipboard access is unavailable. Select the text and copy it manually.");
    }
  };

  return (
    <AnnouncementContext.Provider
      value={{
        source,
        paragraphPages,
        uploadedFile,
        isDemo,
        consentToOpenRouter,
        setConsentToOpenRouter,
        consentToAI,
        setConsentToAI,
        isEditing,
        analysis,
        isLoading,
        progress,
        isExtracting,
        error,
        activeEvidenceId,
        copyMessage,
        changeSource,
        loadDemo,
        loadDemoAndAnalyze,
        loadCanonicalDemo,
        startNewInvestigation,
        clearSource,
        prepareBrief,
        uploadDocument,
        startEditing,
        setActiveEvidenceId,
        copyText,
      }}
    >
      {children}
    </AnnouncementContext.Provider>
  );
}

export function useAnnouncement() {
  const context = useContext(AnnouncementContext);
  if (!context) {
    throw new Error("useAnnouncement must be used within an AnnouncementProvider.");
  }
  return context;
}
