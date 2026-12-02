"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { ArrowUpRight, Move, RotateCcw } from "lucide-react";
import { projects, reservedProjectPositions, type ProjectLink } from "./about-data";
import { ProjectSymbol } from "./project-symbol";

type Offset = { x: number; y: number };
type Rect = { left: number; top: number; right: number; bottom: number };

/** Movement (px) before a press becomes a drag; below it, the press is a normal click. */
const DRAG_THRESHOLD = 6;
/** Free space kept around the heading so widgets never cover it. */
const HEADING_MARGIN = 12;
const DESKTOP_QUERY = "(min-width: 768px)";

const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const shift = (rect: Rect, o: Offset): Rect => ({ left: rect.left + o.x, right: rect.right + o.x, top: rect.top + o.y, bottom: rect.bottom + o.y });

/**
 * Floating project widgets (plus faint marks for unfilled placements) around the centred "Project Links" heading.
 * Desktop/tablet: absolutely placed (positions from about-data.ts) and draggable with pointer events,
 * kept inside the area and off the heading. Mobile: a plain two-column list, no dragging.
 */
export function ProjectLinks() {
  const areaRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLDivElement>(null);
  const [offsets, setOffsets] = useState<Record<string, Offset>>({});
  const [draggingId, setDraggingId] = useState<string | null>(null);

  // Pixel offsets are only valid for the size they were made at: reset them when the area resizes.
  useEffect(() => {
    const area = areaRef.current;
    if (!area || typeof ResizeObserver === "undefined") return;
    let width = area.clientWidth;
    const observer = new ResizeObserver(() => {
      if (area.clientWidth !== width) { width = area.clientWidth; setOffsets({}); }
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const moved = Object.values(offsets).some((o) => o.x !== 0 || o.y !== 0);

  return (
    <section aria-labelledby="project-links-heading" className="relative overflow-hidden rounded-xl border border-slate-200 bg-white px-4 py-8 shadow-xs sm:px-6 md:py-6">
      <GeometryDecorations />
      <div ref={areaRef} className="relative md:h-[34rem] lg:h-[36rem]">
        <div ref={headingRef} className="relative z-10 mx-auto mb-6 max-w-[15rem] text-center md:absolute md:top-[42%] md:left-1/2 md:mb-0 md:-translate-x-1/2 md:-translate-y-1/2">
          <span className="block font-mono text-[11px] font-semibold tracking-widest text-emerald-700 uppercase">Web &amp; applications</span>
          <h2 id="project-links-heading" className="mt-1 text-3xl font-semibold tracking-tight text-[#0b1120] lg:text-4xl">Project Links</h2>
          <p className="mt-2 hidden text-xs text-slate-500 md:block">
            <Move size={12} className="mr-1 inline align-[-2px]" aria-hidden="true" />
            Drag the widgets to rearrange them.
          </p>
        </div>

        {/* Placements from the sketch not yet filled by a real project: faint marks only. */}
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 hidden md:block">
          {reservedProjectPositions.map((slot) => (
            <span
              key={`${slot.left}-${slot.top}`}
              style={{ left: `${slot.left}%`, top: `${slot.top}%`, rotate: `${slot.rotate * 4}deg` }}
              className="absolute flex size-16 translate-x-10 items-center justify-center rounded-full border border-dashed border-slate-300 text-slate-300 lg:translate-x-16"
            >
              <ProjectSymbol symbol={slot.symbol} className="size-7" />
            </span>
          ))}
        </div>

        <ul className="grid grid-cols-2 gap-3 md:pointer-events-none md:absolute md:inset-0 md:block">
          {projects.map((project) => (
            <ProjectWidget
              key={project.id}
              project={project}
              offset={offsets[project.id] ?? { x: 0, y: 0 }}
              dragging={draggingId === project.id}
              areaRef={areaRef}
              headingRef={headingRef}
              onDragState={(active) => setDraggingId(active ? project.id : null)}
              onMove={(offset) => setOffsets((current) => ({ ...current, [project.id]: offset }))}
            />
          ))}
        </ul>

        {moved && (
          <button
            type="button"
            onClick={() => setOffsets({})}
            className="absolute right-0 bottom-0 z-20 hidden items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-emerald-700 md:inline-flex"
          >
            <RotateCcw size={12} aria-hidden="true" />
            Reset layout
          </button>
        )}
      </div>
    </section>
  );
}

type WidgetProps = {
  project: ProjectLink;
  offset: Offset;
  dragging: boolean;
  areaRef: React.RefObject<HTMLDivElement | null>;
  headingRef: React.RefObject<HTMLDivElement | null>;
  onDragState: (active: boolean) => void;
  onMove: (offset: Offset) => void;
};

function ProjectWidget({ project, offset, dragging, areaRef, headingRef, onDragState, onMove }: WidgetProps) {
  const drag = useRef<{ pointerId: number; startX: number; startY: number; start: Offset; last: Offset; base: Rect; bounds: Rect; heading: Rect | null; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const configured = Boolean(project.url);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || !window.matchMedia(DESKTOP_QUERY).matches) return;
    const area = areaRef.current?.getBoundingClientRect();
    if (!area) return;
    const own = event.currentTarget.getBoundingClientRect();
    const heading = headingRef.current?.getBoundingClientRect();
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      start: offset,
      last: offset,
      // Widget rect without its current offset, so offsets can be applied absolutely.
      base: shift({ left: own.left, top: own.top, right: own.right, bottom: own.bottom }, { x: -offset.x, y: -offset.y }),
      bounds: { left: area.left, top: area.top, right: area.right, bottom: area.bottom },
      heading: heading ? { left: heading.left - HEADING_MARGIN, top: heading.top - HEADING_MARGIN, right: heading.right + HEADING_MARGIN, bottom: heading.bottom + HEADING_MARGIN } : null,
      active: false,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      state.active = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      onDragState(true);
    }
    event.preventDefault();
    const { base, bounds } = state;
    // Keep the widget inside the Project Links area.
    const x = Math.min(Math.max(state.start.x + dx, bounds.left - base.left), bounds.right - base.right);
    const y = Math.min(Math.max(state.start.y + dy, bounds.top - base.top), bounds.bottom - base.bottom);
    // Never cover the heading: try the full move, then each axis alone, else stay put.
    const candidates: Offset[] = [{ x, y }, { x, y: state.last.y }, { x: state.last.x, y }];
    const next = candidates.find((c) => !state.heading || !overlaps(shift(base, c), state.heading));
    if (next && (next.x !== state.last.x || next.y !== state.last.y)) {
      state.last = next;
      onMove(next);
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    if (state.active) {
      suppressClick.current = true; // the click that follows a drag must not open the link
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      onDragState(false);
    }
    drag.current = null;
  };

  const onClickCapture = (event: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const style = {
    "--l": `${project.position.left}%`,
    "--t": `${project.position.top}%`,
    "--r": dragging ? "0deg" : `${project.position.rotate}deg`,
    "--dx": `${offset.x}px`,
    "--dy": `${offset.y}px`,
  } as CSSProperties;

  const card = (
    <>
      <span className={`flex size-11 shrink-0 items-center justify-center rounded-lg border md:size-12 ${configured ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-slate-200 bg-slate-50 text-slate-400"}`}>
        <ProjectSymbol symbol={project.symbol} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-start gap-1 text-sm leading-snug font-semibold text-[#0b1120]">
          <span className="min-w-0">{project.name}</span>
          {configured && <ArrowUpRight size={14} className="mt-0.5 shrink-0 text-emerald-700 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 motion-reduce:transition-none" aria-hidden="true" />}
        </span>
        {project.description && <span className="mt-0.5 block text-xs leading-snug text-slate-500">{project.description}</span>}
        {!configured && <span className="mt-1 inline-block rounded border border-dashed border-slate-300 px-1.5 py-px font-mono text-[10px] text-slate-500">Link not configured yet</span>}
      </span>
    </>
  );

  const surface = `group flex h-full w-full touch-auto items-start gap-3 rounded-xl border bg-white p-3 text-left shadow-sm select-none md:touch-none md:cursor-grab md:p-3.5 ${
    dragging ? "md:cursor-grabbing border-emerald-500 shadow-xl ring-2 ring-emerald-500/30" : "border-slate-200 hover:border-slate-300 hover:shadow-md"
  } ${configured ? "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700" : "border-dashed"}`;

  const handlers = { onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onClickCapture, onDragStart: (e: React.DragEvent) => e.preventDefault() };

  const external = project.url?.startsWith("http");

  return (
    <li
      style={style}
      className={`md:pointer-events-auto md:absolute md:top-[var(--t)] md:left-[var(--l)] md:w-[11rem] md:[transform:translate(var(--dx),var(--dy))_rotate(var(--r))] lg:w-[13.5rem] ${
        dragging ? "z-30 md:scale-[1.03]" : "z-10 transition-[transform,scale] duration-200 motion-reduce:transition-none"
      }`}
    >
      {project.url ? (
        external ? (
          <a href={project.url} target="_blank" rel="noopener noreferrer" draggable={false} className={surface} aria-label={`${project.name} (opens in a new tab)`} {...handlers}>
            {card}
          </a>
        ) : (
          <Link href={project.url} draggable={false} className={surface} {...handlers}>
            {card}
          </Link>
        )
      ) : (
        <div className={surface} aria-label={`${project.name}: link not configured yet`} role="group" {...handlers}>
          {card}
        </div>
      )}
    </li>
  );
}

/** A few quiet outline shapes behind the widgets (CSS/SVG only, not interactive). */
function GeometryDecorations() {
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.2 };
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 text-slate-300">
      <div className="absolute inset-0 opacity-[0.35] [background-image:radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:18px_18px]" />
      <svg className="absolute top-[18%] left-[38%] size-10 text-emerald-300" viewBox="0 0 40 40"><circle cx="20" cy="20" r="17" {...stroke} /></svg>
      <svg className="absolute top-[8%] right-[6%] size-8" viewBox="0 0 32 32"><path d="M16 4 28 27H4Z" {...stroke} /></svg>
      <svg className="absolute bottom-[10%] left-[44%] hidden size-7 md:block" viewBox="0 0 28 28"><rect x="7" y="7" width="14" height="14" transform="rotate(45 14 14)" {...stroke} /></svg>
      <svg className="absolute bottom-[30%] left-[4%] hidden size-12 text-emerald-200 md:block" viewBox="0 0 48 48">
        <circle cx="24" cy="15" r="8" {...stroke} /><circle cx="24" cy="33" r="8" {...stroke} /><circle cx="15" cy="24" r="8" {...stroke} /><circle cx="33" cy="24" r="8" {...stroke} />
      </svg>
      <svg className="absolute top-[30%] right-[30%] hidden h-4 w-16 md:block" viewBox="0 0 64 16"><path d="M2 12 14 4l12 8 12-8 12 8 12-8" {...stroke} /></svg>
    </div>
  );
}
