import Link from "next/link";
import { Suspense } from "react";
import { DsaWeekendTests } from "@/components/DsaWeekendTest";
import { Loading } from "@/components/ui";
import { WeekendTests } from "@/components/WeekendTest";

export const metadata = { title: "Weekend test" };

const TABS = [
  { slug: "backend", title: "Backend", href: "/weekend" },
  { slug: "dsa", title: "DSA", href: "/weekend?tab=dsa" },
];

/** /weekend: Backend | DSA tabs (`?tab=dsa`), like the skill map's subject tabs. */
export default function WeekendPage({ searchParams }: PageProps<"/weekend">) {
  return (
    <Suspense fallback={<Loading />}>
      {searchParams.then(({ tab }) => {
        const current = tab === "dsa" ? "dsa" : "backend";
        return (
          <div className="mx-auto max-w-3xl space-y-6">
            <nav aria-label="Weekend test kinds" className="flex w-fit gap-1 rounded-lg border border-ink-800 bg-ink-900 p-1">
              {TABS.map((t) => (
                <Link
                  key={t.slug}
                  href={t.href}
                  aria-current={t.slug === current ? "page" : undefined}
                  className={`rounded-md px-4 py-1.5 font-display text-sm font-semibold tracking-wide transition-colors ${
                    t.slug === current ? "bg-signal text-void" : "text-ink-400 hover:bg-ink-850 hover:text-ink-100"
                  }`}
                >
                  {t.title}
                </Link>
              ))}
            </nav>
            {current === "dsa" ? <DsaWeekendTests /> : <WeekendTests />}
          </div>
        );
      })}
    </Suspense>
  );
}
