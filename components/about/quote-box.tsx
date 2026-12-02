"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { RefreshCw } from "lucide-react";
import { quotes } from "./about-data";

const LAST_QUOTE_KEY = "clearnotice.about.lastQuote";
const TYPE_INTERVAL_MS = 22;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function useReducedMotion() {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);
}

/** A random quote index different from `avoid` (when there is more than one quote). */
function pickQuote(avoid: number | null) {
  if (quotes.length < 2) return 0;
  let next = Math.floor(Math.random() * (quotes.length - 1));
  if (avoid !== null && next >= avoid) next += 1;
  return next;
}

function readLastQuote() {
  try {
    const value = Number(localStorage.getItem(LAST_QUOTE_KEY));
    return Number.isInteger(value) && value >= 0 && value < quotes.length ? value : null;
  } catch { return null; }
}

function saveLastQuote(index: number) {
  try { localStorage.setItem(LAST_QUOTE_KEY, String(index)); } catch { /* storage unavailable: repeats are just more likely */ }
}

/**
 * A short quote that changes on every visit (avoiding the one shown last time in this browser) and on
 * refresh. It slides in and types out briefly; with reduced motion it appears at once.
 */
export function QuoteBox({ attribution }: { attribution: string }) {
  const reducedMotion = useReducedMotion();
  const [index, setIndex] = useState<number | null>(null);
  const [typed, setTyped] = useState(0);

  // Pick the first quote after mount: localStorage is not available during server rendering.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const first = pickQuote(readLastQuote());
      saveLastQuote(first);
      setTyped(0);
      setIndex(first);
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  const quote = index === null ? "" : quotes[index];

  // Restrained typing effect: about half a second to a second per quote.
  useEffect(() => {
    if (!quote || reducedMotion) return;
    const timer = window.setInterval(() => {
      setTyped((count) => {
        if (count >= quote.length) { window.clearInterval(timer); return count; }
        return count + 1;
      });
    }, TYPE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [quote, reducedMotion]);

  const refresh = () => {
    const next = pickQuote(index);
    saveLastQuote(next);
    setTyped(0);
    setIndex(next);
  };

  const visible = reducedMotion ? quote : quote.slice(0, typed);
  const typing = !reducedMotion && typed < quote.length;

  return (
    <figure className="relative w-full">
      <div
        key={index ?? "loading"}
        className="relative min-h-[6.5rem] border-2 border-[#0b1120] bg-white px-5 pt-3 pb-5 shadow-[6px_6px_0_0_#10b981] animate-in fade-in slide-in-from-left-4 duration-300 motion-reduce:animate-none"
      >
        <span className="block text-left font-mono text-[11px] font-semibold tracking-wider text-emerald-700 uppercase">Quotes:</span>
        <blockquote className="mt-1.5 pr-8 text-left">
          {/* Screen readers get the complete quote once; the typed text is visual only. */}
          <p className="sr-only" aria-live="polite">{quote}</p>
          <p aria-hidden="true" className="min-h-[3.25rem] font-serif text-lg leading-relaxed text-[#0b1120] italic sm:text-xl">
            {visible}
            {typing && <span className="ml-0.5 inline-block h-[1.1em] w-[2px] translate-y-[3px] animate-pulse bg-emerald-600" />}
          </p>
        </blockquote>
        <button
          type="button"
          onClick={refresh}
          disabled={index === null}
          aria-label="Show another quote"
          title="Show another quote"
          className="absolute right-2.5 bottom-2.5 inline-flex size-8 items-center justify-center rounded-md text-slate-500 hover:bg-emerald-50 hover:text-emerald-800 focus-visible:outline-2 focus-visible:outline-emerald-700 disabled:opacity-40"
        >
          <RefreshCw size={15} aria-hidden="true" />
        </button>
      </div>
      <figcaption className="mt-2.5 pl-1 text-left font-serif text-base text-slate-700 italic">&mdash; {attribution}</figcaption>
    </figure>
  );
}
