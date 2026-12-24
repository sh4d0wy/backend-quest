import type { Metadata } from "next";
import Link from "next/link";
import { GlossaryProvider } from "@/components/Glossary";
import { HeaderStats } from "@/components/HeaderStats";
import { LevelUp } from "@/components/LevelUp";
import { SyncToast } from "@/components/leetcode";
import { NavLinks } from "@/components/NavLinks";
import { UserMenu } from "@/components/UserMenu";
import "@/components/quest.css";

export const metadata: Metadata = {
  title: { default: "Backend Course", template: "%s | Backend Course" },
  description: "Self-paced backend engineering course with graded Node.js exercises.",
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  // --header-h fixes the header's height (two rows, one from lg up); sticky and scroll offsets read it.
  return (
    <div className="quest-bg flex min-h-full flex-1 flex-col [--header-h:5.5625rem] lg:[--header-h:3.3125rem] font-sans text-ink-100">
      <a
        href="#main"
        className="sr-only z-30 rounded-md bg-signal px-3 py-2 font-semibold text-void focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-20 h-(--header-h) border-b border-ink-800 bg-void/80 backdrop-blur-md">
        <nav aria-label="Main" className="mx-auto grid h-full max-w-6xl grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 px-4 py-2.5 lg:flex lg:gap-x-6">
          <Link href="/dashboard" className="group flex items-center gap-2 font-display text-lg font-bold tracking-wide">
            <span className="grid h-8 w-8 place-items-center rounded-md border border-signal/50 bg-signal/10 text-signal transition-transform group-hover:rotate-6">
              {"{}"}
            </span>
            <span className="hidden sm:inline">
              backend<span className="text-signal">.quest</span>
            </span>
          </Link>
          <NavLinks />
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
            <HeaderStats />
            <UserMenu />
          </div>
        </nav>
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:py-10">
        <GlossaryProvider>{children}</GlossaryProvider>
      </main>
      <SyncToast />
      <LevelUp />
    </div>
  );
}
