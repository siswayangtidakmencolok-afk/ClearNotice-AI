import { Mail, MapPin, UserRound, CalendarCheck2 } from "lucide-react";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { developer, socialLinks, type SocialLink } from "./about-data";
import { CapabilityExplorer } from "./capability-explorer";
import { FallbackImage } from "./fallback-image";
import { ProjectLinks } from "./project-links";
import { QuoteBox } from "./quote-box";

export function AboutPage() {
  return (
    <WorkspaceShell>
      <div className="mx-auto w-full max-w-6xl space-y-12 pb-12">
        <ProductIntro />
        <CapabilityExplorer />
        <DeveloperProfile />
        <ProjectLinks />
        <ThankYou />
      </div>
    </WorkspaceShell>
  );
}

function ProductIntro() {
  return (
    <section aria-labelledby="about-heading" className="relative overflow-hidden rounded-xl bg-[#0b1120] px-6 py-8 text-slate-200 shadow-sm md:px-10 md:py-10">
      <div aria-hidden="true" className="pointer-events-none absolute -top-24 -right-24 size-80 rounded-full bg-emerald-500/15 blur-3xl" />
      <div className="relative max-w-3xl space-y-4">
        <span className="inline-flex items-center gap-2 rounded border border-emerald-800/80 bg-emerald-950/60 px-2.5 py-1 font-mono text-[11px] font-semibold tracking-wider text-emerald-300 uppercase">
          <span className="size-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          About ClearNotice
        </span>
        <h1 id="about-heading" className="text-3xl font-bold tracking-tight text-white md:text-4xl">ClearNotice AI</h1>
        <p className="text-lg text-slate-300">Understand announcements. Discover opportunities. Take action.</p>
        <p className="max-w-2xl text-sm leading-relaxed text-slate-400">
          ClearNotice AI turns official announcements (scholarships, grants, competitions, programmes) into a structured brief you can check against the source. Findings link back to the exact passage they came from, and anything the announcement does not state is marked as unknown instead of guessed.
        </p>
      </div>
    </section>
  );
}

function DeveloperProfile() {
  return (
    <section aria-labelledby="developer-heading" className="relative overflow-hidden rounded-xl border border-slate-200 bg-white px-6 py-10 shadow-xs md:px-12">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-40 [background-image:radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px]" />
      <div className="relative mx-auto flex max-w-2xl flex-col items-center gap-5 text-center">
        <span className="font-mono text-[11px] font-semibold tracking-widest text-emerald-700 uppercase">The developer</span>
        <div>
          <h2 id="developer-heading" className="text-3xl font-bold tracking-tight text-[#0b1120] md:text-4xl">{developer.name}</h2>
          <svg aria-hidden="true" className="mx-auto mt-1 h-3 w-64 text-emerald-500" viewBox="0 0 240 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M4 8C48 3 132 2 236 7M20 10C80 7 170 8 220 10" />
          </svg>
        </div>

        <div className="relative">
          <div aria-hidden="true" className="absolute -inset-1.5 rounded-full bg-emerald-300/50 blur-md" />
          <div className="relative size-36 overflow-hidden rounded-full bg-slate-100 shadow-md ring-4 ring-white">
            <FallbackImage
              src={developer.photo}
              alt={`Portrait of ${developer.name}`}
              width={288}
              height={288}
              priority
              className="size-full object-cover"
              fallback={<span className="flex size-full items-center justify-center text-slate-400"><UserRound size={56} aria-hidden="true" /><span className="sr-only">Profile photo not available</span></span>}
            />
          </div>
        </div>

        <ul className="flex flex-wrap items-center justify-center gap-2" aria-label="Details">
          <li className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"><MapPin size={14} className="text-slate-400" aria-hidden="true" />{developer.location}</li>
          <li className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700"><CalendarCheck2 size={14} className="text-slate-400" aria-hidden="true" />Age {developer.age}</li>
        </ul>

        <div className="space-y-2">
          <span className="block font-mono text-[11px] tracking-wider text-slate-400 uppercase">Skills &amp; roles</span>
          <ul className="flex max-w-xl flex-wrap justify-center gap-2">
            {developer.skills.map((skill, i) => (
              <li key={skill} className={`rounded-md px-3 py-1 text-xs font-semibold ${i === developer.skills.length - 1 ? "bg-[#0b1120] text-emerald-300" : "border border-slate-200 bg-white text-[#0b1120]"}`}>
                {skill}
              </li>
            ))}
          </ul>
        </div>

        <SocialOrbit />
      </div>
    </section>
  );
}

/** Social links on a half-circle arc under the heading (peak in the middle, ends lower). */
function SocialOrbit() {
  const count = socialLinks.length;
  return (
    <div className="w-full pt-6">
      <h3 className="text-center text-lg font-semibold tracking-tight text-[#0b1120]">Social Media</h3>
      <div className="relative mx-auto mt-3 h-40 w-full max-w-lg sm:h-52">
        <svg aria-hidden="true" viewBox="0 0 100 60" preserveAspectRatio="none" className="absolute inset-0 h-full w-full text-slate-200">
          <path d="M6 55A44 46 0 0 1 94 55" fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
        </svg>
        <ul>
          {socialLinks.map((link, i) => {
            // Evenly spaced angles from 165° (left) to 15° (right) on the upper half of a circle.
            const angle = ((165 - (150 * i) / Math.max(1, count - 1)) * Math.PI) / 180;
            const style = { left: `${50 + 44 * Math.cos(angle)}%`, top: `${86 - 76 * Math.sin(angle)}%` };
            return <SocialItem key={link.id} link={link} style={style} />;
          })}
        </ul>
      </div>
    </div>
  );
}

function SocialItem({ link, style }: { link: SocialLink; style: React.CSSProperties }) {
  const position = "absolute -translate-x-1/2 -translate-y-1/2";
  const icon = <span className="flex size-12 items-center justify-center rounded-full border border-slate-200 bg-white shadow-xs transition-[background-color,border-color,color,translate] duration-200 group-hover:-translate-y-1 motion-reduce:transition-none">{socialIcon(link.id)}</span>;
  if (!link.url) {
    return (
      <li style={style} className={`${position} flex flex-col items-center gap-1 text-slate-400`} title={`${link.label}: link not configured yet`}>
        <span className="opacity-60">{icon}</span>
        <span className="font-mono text-[10px]">{link.label}</span>
        <span className="sr-only">link not configured yet</span>
      </li>
    );
  }
  const external = link.url.startsWith("http");
  return (
    <li style={style} className={position}>
      <a
        href={link.url}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        className="group flex flex-col items-center gap-1 rounded-xl text-[#0b1120] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 [&>span:first-child]:hover:border-[#0b1120] [&>span:first-child]:hover:bg-[#0b1120] [&>span:first-child]:hover:text-emerald-300"
        aria-label={external ? `${link.label} (opens in a new tab)` : link.label}
      >
        {icon}
        <span className="font-mono text-[10px] text-slate-600">{link.label}</span>
      </a>
    </li>
  );
}

function socialIcon(id: SocialLink["id"]) {
  if (id === "email") return <Mail size={19} aria-hidden="true" />;
  const paths: Record<Exclude<SocialLink["id"], "email">, string> = {
    github: "M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z",
    linkedin: "M19 0h-14c-2.761 0-5 2.239-5 5v14c0 2.761 2.239 5 5 5h14c2.762 0 5-2.239 5-5v-14c0-2.761-2.238-5-5-5zm-11 19h-3v-11h3v11zm-1.5-12.268c-.966 0-1.75-.79-1.75-1.764s.784-1.764 1.75-1.764 1.75.79 1.75 1.764-.783 1.764-1.75 1.764zm13.5 12.268h-3v-5.604c0-3.368-4-3.113-4 0v5.604h-3v-11h3v1.765c1.396-2.586 7-2.777 7 2.476v6.759z",
    instagram: "M12 2.163c3.204 0 3.584.012 4.85.07 3.252.148 4.771 1.691 4.919 4.919.058 1.265.069 1.645.069 4.849 0 3.205-.012 3.584-.069 4.849-.149 3.225-1.664 4.771-4.919 4.919-1.266.058-1.644.07-4.85.07-3.204 0-3.584-.012-4.849-.07-3.26-.149-4.771-1.699-4.919-4.92-.058-1.265-.07-1.644-.07-4.849 0-3.204.013-3.583.07-4.849.149-3.227 1.664-4.771 4.919-4.919 1.266-.057 1.645-.069 4.849-.069zm0-2.163c-3.259 0-3.667.014-4.947.072-4.358.2-6.78 2.618-6.98 6.98-.059 1.281-.073 1.689-.073 4.948 0 3.259.014 3.668.072 4.948.2 4.358 2.618 6.78 6.98 6.98 1.281.058 1.689.072 4.948.072 3.259 0 3.668-.014 4.948-.072 4.354-.2 6.782-2.618 6.979-6.98.059-1.28.073-1.689.073-4.948 0-3.259-.014-3.667-.072-4.947-.196-4.354-2.617-6.78-6.979-6.98-1.281-.059-1.69-.073-4.949-.073zm0 5.838c-3.403 0-6.162 2.759-6.162 6.162s2.759 6.163 6.162 6.163 6.162-2.759 6.162-6.163c0-3.403-2.759-6.162-6.162-6.162zm0 10.162c-2.209 0-4-1.79-4-4 0-2.209 1.791-4 4-4s4 1.791 4 4c0 2.21-1.791 4-4 4zm6.406-11.845c-.796 0-1.441.645-1.441 1.44s.645 1.44 1.441 1.44c.795 0 1.439-.645 1.439-1.44s-.644-1.44-1.439-1.44z",
    x: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
    discord: "M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.929 1.793 8.18 1.793 12.061 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.893.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z",
  };
  return <svg viewBox="0 0 24 24" className="size-[19px] fill-current" aria-hidden="true"><path d={paths[id]} /></svg>;
}

function ThankYou() {
  return (
    <section aria-labelledby="thanks-heading" className="relative px-2 pt-4 text-center">
      <h2 id="thanks-heading" className="font-serif text-4xl font-medium tracking-tight text-[#0b1120] italic md:text-5xl">
        Thank You
      </h2>
      <svg aria-hidden="true" className="mx-auto mt-2 h-2.5 w-40 text-emerald-500" viewBox="0 0 160 10" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d="M3 6C40 2 110 2 157 5" />
      </svg>
      <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-slate-600">
        Built with curiosity, continuous learning, and a passion for solving problems through technology.
      </p>

      {/* Sketch layout: quote box left with attribution beneath it; signature to the right, set lower. */}
      <div className="mx-auto mt-8 grid max-w-4xl grid-cols-1 items-start gap-10 md:grid-cols-[minmax(0,1fr)_16rem] md:gap-12">
        <QuoteBox attribution="Fhazwan" />

      <div className="flex flex-col items-center md:mt-14">
        {/* The signature is a photo on lined paper: frame the ink (cropped, never stretched), lift the
            paper to white and multiply-blend it into the page so only the strokes remain. */}
        <div className="aspect-[12/5] w-64 overflow-hidden">
          <FallbackImage
            src={developer.signature}
            alt={`Signature of ${developer.name}`}
            width={developer.signatureSize.width}
            height={developer.signatureSize.height}
            sizes="16rem"
            className="size-full object-cover object-[50%_44%] mix-blend-multiply brightness-150 contrast-[3] grayscale"
            fallback={<span className="sr-only">Signature image not available</span>}
          />
        </div>
        <span aria-hidden="true" className="mt-1 h-px w-52 bg-[#0b1120]" />
        <span className="mt-2 text-sm font-semibold tracking-wide text-[#0b1120]">{developer.name}</span>
        <span className="mt-0.5 font-mono text-[11px] text-slate-500">{developer.descriptor}</span>
      </div>
      </div>
    </section>
  );
}
