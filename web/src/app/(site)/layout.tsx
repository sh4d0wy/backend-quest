import type { Metadata } from "next";
import Link from "next/link";
import { HeaderStats } from "@/components/HeaderStats";

export const metadata: Metadata = {
  title: { default: "Backend Course", template: "%s | Backend Course" },
  description: "Self-paced backend engineering course with graded Node.js exercises.",
};

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-zinc-950 font-sans text-zinc-100">
      <header className="sticky top-0 z-10 border-b border-zinc-800 bg-zinc-950/90 backdrop-blur">
        <nav className="mx-auto flex max-w-6xl items-center gap-6 px-4 py-3">
          <Link href="/dashboard" className="font-bold tracking-tight">
            <span className="text-violet-400">{"{"}</span>backend<span className="text-violet-400">{"}"}</span>
          </Link>
          <Link href="/dashboard" className="text-sm text-zinc-400 hover:text-zinc-100">Dashboard</Link>
          <Link href="/chapters" className="text-sm text-zinc-400 hover:text-zinc-100">Curriculum</Link>
          <div className="ml-auto">
            <HeaderStats />
          </div>
        </nav>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8">{children}</main>
    </div>
  );
}
