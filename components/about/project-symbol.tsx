import type { ProjectSymbol as Symbol } from "./about-data";

/** Minimal line-art marks for project widgets (decorative; the project name is the accessible label). */
export function ProjectSymbol({ symbol, className = "size-7" }: { symbol: Symbol; className?: string }) {
  const common = { fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      {symbol === "clearnotice" && (
        <>
          <rect x="5" y="5" width="22" height="22" rx="5" {...common} />
          <circle cx="16" cy="16" r="4.5" fill="currentColor" stroke="none" />
        </>
      )}
      {symbol === "hexagon" && (
        <>
          <path d="M16 3.5 27 9.75v12.5L16 28.5 5 22.25V9.75Z" {...common} />
          <path d="M16 10.5 21 13.3v5.4L16 21.5l-5-2.8v-5.4Z" {...common} />
        </>
      )}
      {symbol === "circle-lens" && (
        <>
          <circle cx="16" cy="16" r="11.5" {...common} />
          <circle cx="16" cy="16" r="6" {...common} />
          <path d="M16 4.5v5M16 22.5v5M4.5 16h5M22.5 16h5" {...common} />
        </>
      )}
      {symbol === "triangle" && (
        <>
          <path d="M16 4 28.5 26.5h-25Z" {...common} />
          <path d="M16 13.5 21.5 23h-11Z" {...common} />
        </>
      )}
      {symbol === "square" && (
        <>
          <rect x="5" y="5" width="22" height="22" rx="1.5" {...common} />
          <rect x="11" y="11" width="10" height="10" rx="1" transform="rotate(45 16 16)" {...common} />
        </>
      )}
      {symbol === "flower" && (
        <>
          <circle cx="16" cy="9.5" r="5" {...common} />
          <circle cx="16" cy="22.5" r="5" {...common} />
          <circle cx="9.5" cy="16" r="5" {...common} />
          <circle cx="22.5" cy="16" r="5" {...common} />
          <circle cx="16" cy="16" r="1.8" fill="currentColor" stroke="none" />
        </>
      )}
    </svg>
  );
}
