"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { BookOpenText, ChevronLeft, ChevronRight, Compass, FileSearch, Languages, Library, Megaphone } from "lucide-react";
import { architectureGroups, capabilities, ragWorkflow, technicalNotes, type ArchitectureItem, type ArchitectureStatus, type Capability } from "./about-data";

type PanelId = "architecture" | "capabilities";

const capabilityIcons: Record<Capability["icon"], typeof Megaphone> = {
  announcement: Megaphone,
  summary: BookOpenText,
  translation: Languages,
  navigator: Compass,
  source: FileSearch,
  library: Library,
};

/**
 * ClearNotice AI in a central diamond; the left arrow opens the technical architecture panel, the
 * right arrow opens Tools & Capabilities. Both panels stay mounted on desktop (only one visible), so
 * switching never changes the section height; on small screens only the open panel takes space.
 */
export function CapabilityExplorer() {
  const [open, setOpen] = useState<PanelId | null>("capabilities");
  const toggle = (id: PanelId) => setOpen((current) => (current === id ? null : id));

  return (
    <section aria-labelledby="capabilities-heading" className="relative overflow-hidden rounded-xl border border-slate-200 bg-white px-4 py-10 shadow-xs sm:px-6 lg:px-8">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-30 [background-image:linear-gradient(#e2e8f0_1px,transparent_1px)] [background-size:100%_28px]" />
      <div className="relative text-center">
        <span className="block font-mono text-[11px] font-semibold tracking-widest text-emerald-700 uppercase">Inside ClearNotice</span>
        <h2 id="capabilities-heading" className="text-2xl font-semibold tracking-tight text-[#0b1120]">Tools &amp; Capabilities</h2>
        <p className="mt-1 text-xs text-slate-500">Use the arrows: left for the technical architecture, right for the tools.</p>
      </div>

      <div className="relative mt-8 grid grid-cols-1 items-start gap-8 lg:h-[45rem] lg:grid-cols-[minmax(0,1fr)_21rem_minmax(0,1fr)] lg:gap-4">
        <Panel id="architecture" side="left" open={open === "architecture"} className="order-2 lg:order-1">
          <ArchitecturePanel />
        </Panel>

        <div className="order-1 lg:order-2 lg:self-center">
          <CentralDiamond open={open} onToggle={toggle} />
        </div>

        <Panel id="capabilities" side="right" open={open === "capabilities"} className="order-3">
          <CapabilitiesPanel />
        </Panel>
      </div>
    </section>
  );
}

function Panel({ id, side, open, className, children }: { id: PanelId; side: "left" | "right"; open: boolean; className: string; children: ReactNode }) {
  const hiddenShift = side === "left" ? "-translate-x-6" : "translate-x-6";
  return (
    <div
      id={`about-panel-${id}`}
      role="region"
      aria-label={id === "architecture" ? "AI tools and technical architecture" : "Tools and capabilities"}
      aria-hidden={!open}
      inert={!open}
      tabIndex={open ? 0 : -1}
      className={`${className} lg:h-full lg:overflow-y-auto lg:overscroll-contain lg:[scrollbar-width:thin] transition-[opacity,translate,filter,visibility] duration-500 ease-out motion-reduce:transition-none ${
        open ? `translate-x-0 opacity-100 blur-none about-panel-in-${side}` : `hidden ${hiddenShift} opacity-0 blur-md lg:invisible lg:block`
      }`}
    >
      {children}
    </div>
  );
}

function CentralDiamond({ open, onToggle }: { open: PanelId | null; onToggle: (id: PanelId) => void }) {
  const arrow = (id: PanelId, side: "left" | "right") => {
    const active = open === id;
    const label = id === "architecture" ? "AI tools & architecture" : "Tools & capabilities";
    return (
      <button
        type="button"
        onClick={() => onToggle(id)}
        aria-expanded={active}
        aria-controls={`about-panel-${id}`}
        aria-label={`${active ? "Hide" : "Show"} ${label}`}
        title={label}
        className={`group relative z-10 inline-flex size-11 shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 ${
          active ? "border-emerald-600 bg-emerald-600 text-white" : "border-slate-300 bg-white text-[#0b1120] hover:border-emerald-600 hover:text-emerald-700"
        }`}
      >
        {side === "left" ? <ChevronLeft size={20} aria-hidden="true" /> : <ChevronRight size={20} aria-hidden="true" />}
      </button>
    );
  };

  return (
    <div className="flex flex-col items-center">
      <svg aria-hidden="true" viewBox="0 0 60 22" className="h-5 w-14 text-slate-400"><path d="M22 10 30 3l8 7M10 20q20-12 40 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>

      <div className="flex w-full items-center justify-center">
        <span aria-hidden="true" className={`hidden h-px flex-1 border-t border-dashed lg:block ${open === "architecture" ? "border-emerald-500" : "border-slate-300"}`} />
        {arrow("architecture", "left")}
        <Bracket side="left" />
        <div className="relative mx-1 flex size-36 items-center justify-center">
          <div aria-hidden="true" className="absolute inset-4 rotate-45 rounded-md border-2 border-[#0b1120] bg-white shadow-[4px_4px_0_0_#10b981]" />
          <div aria-hidden="true" className="absolute inset-7 rotate-45 rounded-sm border border-emerald-300" />
          <p className="relative text-center text-sm leading-tight font-bold text-[#0b1120]">
            Clear<br />Notice<br /><span className="text-emerald-700">AI</span>
          </p>
        </div>
        <Bracket side="right" />
        {arrow("capabilities", "right")}
        <span aria-hidden="true" className={`hidden h-px flex-1 border-t border-dashed lg:block ${open === "capabilities" ? "border-emerald-500" : "border-slate-300"}`} />
      </div>

      <svg aria-hidden="true" viewBox="0 0 60 22" className="h-5 w-14 text-slate-400"><path d="M10 2q20 12 40 0M22 12l8 7 8-7" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
    </div>
  );
}

function Bracket({ side, className = "h-28 w-4 text-slate-400" }: { side: "left" | "right"; className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 100" preserveAspectRatio="none" className={className}>
      <path d={side === "left" ? "M13 2Q1 50 13 98" : "M3 2Q15 50 3 98"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Wavy separator echoing the sketch's line between groups. */
function WaveRule() {
  return (
    <svg aria-hidden="true" viewBox="0 0 200 8" preserveAspectRatio="none" className="my-4 h-2 w-full text-slate-300">
      <path d="M0 4q5-4 10 0t10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0 10 0" fill="none" stroke="currentColor" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function ArchitecturePanel() {
  return (
    <div className="relative px-6 py-2 sm:px-8">
      {/* Open bracket frame around the whole panel. */}
      <Bracket side="left" className="absolute inset-y-0 left-0 h-full w-5 text-[#0b1120]" />
      <Bracket side="right" className="absolute inset-y-0 right-0 h-full w-5 text-[#0b1120]" />

      <h3 className="text-center font-mono text-xs font-semibold tracking-widest text-emerald-700 uppercase">Information · AI tools</h3>
      <p className="mt-1 text-center text-lg font-semibold text-[#0b1120]">Technical architecture</p>

      {architectureGroups.map((group) => (
        <div key={group.id}>
          <WaveRule />
          <h4 className="mb-2 font-mono text-[11px] font-semibold tracking-wider text-slate-500 uppercase">{group.title}</h4>
          <ItemList items={group.items} />
        </div>
      ))}

      <WaveRule />
      <h4 className="mb-2 font-mono text-[11px] font-semibold tracking-wider text-slate-500 uppercase">RAG workflow</h4>
      <ol className="relative space-y-2.5 border-l border-dashed border-emerald-400 pl-4">
        {ragWorkflow.map((step, i) => (
          <li key={step.id} className="relative text-sm">
            <span aria-hidden="true" className="absolute top-0.5 -left-[1.6rem] flex size-[1.15rem] rotate-45 items-center justify-center border border-[#0b1120] bg-white">
              <span className="-rotate-45 font-mono text-[9px] font-bold text-[#0b1120]">{i + 1}</span>
            </span>
            <span className="font-semibold text-[#0b1120]">{step.name}</span>
            <span className="block text-xs leading-relaxed text-slate-600">{step.description}</span>
          </li>
        ))}
      </ol>

      <WaveRule />
      <h4 className="mb-2 font-mono text-[11px] font-semibold tracking-wider text-slate-500 uppercase">Technical notes</h4>
      <ItemList items={technicalNotes} />
    </div>
  );
}

const statusLabel: Partial<Record<ArchitectureStatus, string>> = { optional: "optional", "not-integrated": "not integrated" };

function ItemList({ items }: { items: ArchitectureItem[] }) {
  return (
    <dl className="space-y-1.5">
      {items.map((item) => {
        const label = item.status ? statusLabel[item.status] : undefined;
        return (
          <div key={item.id} className="grid grid-cols-[0.6rem_minmax(0,1fr)] gap-x-2 text-sm">
            <span aria-hidden="true" className={`mt-[0.45rem] size-1.5 rotate-45 ${item.status === "not-integrated" ? "border border-slate-400" : "bg-emerald-600"}`} />
            <div>
              <dt className="inline font-semibold text-[#0b1120]">{item.name}</dt>
              {label && <span className="ml-1.5 rounded border border-dashed border-slate-300 px-1 font-mono text-[10px] text-slate-500">{label}</span>}
              <dd className="text-xs leading-relaxed text-slate-600">{item.description}</dd>
            </div>
          </div>
        );
      })}
    </dl>
  );
}

function CapabilitiesPanel() {
  return (
    <div className="relative">
      {/* Kite lattice behind the items. */}
      <svg aria-hidden="true" viewBox="0 0 100 300" preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full text-slate-200">
        <path d="M10 0 90 75 10 150 90 225 10 300M90 0 10 75 90 150 10 225 90 300" fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      <ul className="relative space-y-3">
        {capabilities.map(({ title, description, icon, href }, i) => {
          const Icon = capabilityIcons[icon];
          return (
            <li key={title} className={i % 2 ? "lg:pl-10" : "lg:pr-10"}>
              <Link href={href} className="group flex items-start gap-4 rounded-lg bg-white/85 p-2 backdrop-blur-[1px] transition-colors hover:bg-emerald-50/80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700">
                <span className="relative mt-1 flex size-11 shrink-0 items-center justify-center">
                  <span aria-hidden="true" className="absolute inset-1 rotate-45 rounded-sm border-2 border-[#0b1120] bg-white transition-colors group-hover:bg-[#0b1120]" />
                  <Icon size={17} className="relative text-[#0b1120] transition-colors group-hover:text-emerald-300" aria-hidden="true" />
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-1 text-sm font-semibold text-[#0b1120]">
                    {title}
                    <ChevronRight size={14} className="text-emerald-700 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" aria-hidden="true" />
                  </span>
                  <span className="block text-xs leading-relaxed text-slate-600">{description}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
