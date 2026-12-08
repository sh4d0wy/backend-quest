"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";

const LINKS = [
  { href: "/dashboard", label: "Quest log", match: "/dashboard" },
  { href: "/chapters", label: "Skill map", match: "/chapters" },
  { href: "/glossary", label: "Glossary", match: "/glossary" },
];

function Links({ path }: { path?: string }) {
  return (
    <div className="flex items-center gap-1">
      {LINKS.map((l) => {
        const active = !!path?.startsWith(l.match);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`relative rounded-md px-3 py-1.5 font-display text-sm font-semibold tracking-wide transition-colors ${
              active ? "text-ink-100" : "text-ink-400 hover:bg-ink-850 hover:text-ink-100"
            }`}
          >
            {l.label}
            {active && <span className="absolute inset-x-3 -bottom-[11px] h-0.5 rounded-full bg-signal shadow-[0_0_8px_var(--signal)]" />}
          </Link>
        );
      })}
    </div>
  );
}

function ActiveLinks() {
  return <Links path={usePathname()} />;
}

/** The pathname is request-time data under Cache Components, so it streams in; the fallback has no active tab. */
export function NavLinks() {
  return (
    <Suspense fallback={<Links />}>
      <ActiveLinks />
    </Suspense>
  );
}
