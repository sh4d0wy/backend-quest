"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense } from "react";

const LINKS = [
  { href: "/dashboard", label: "Quest log", match: "/dashboard" },
  { href: "/chapters", label: "Skill map", match: "/chapters" },
  { href: "/glossary", label: "Glossary", match: "/glossary" },
  { href: "/weekend", label: "Weekend test", match: "/weekend" },
];

function Links({ path }: { path?: string }) {
  return (
    // Below lg the links get their own second row: logo, four links and stats don't fit on one.
    <div className="order-last col-span-2 flex shrink-0 items-center justify-between sm:justify-start sm:gap-1 lg:order-none">
      {LINKS.map((l) => {
        const active = !!path?.startsWith(l.match);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`relative rounded-md px-1 py-1.5 font-display text-[0.8125rem] font-semibold whitespace-nowrap sm:px-3 sm:text-sm sm:tracking-wide transition-colors ${
              active ? "text-ink-100" : "text-ink-400 hover:bg-ink-850 hover:text-ink-100"
            }`}
          >
            {l.label}
            {active && <span className="absolute inset-x-1 sm:inset-x-3 -bottom-[11px] h-0.5 rounded-full bg-signal shadow-[0_0_8px_var(--signal)]" />}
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
