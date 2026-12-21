"use client";

import { useState } from "react";
import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { Bolt, CountUp, Flame } from "./ui";

export function HeaderStats() {
  const { data } = useSWR<Stats>("/api/stats", fetcher);
  const s = data?.streak;

  // React to changes in the shared stats (mark read, Accepted): "+N XP" pop and a flame flare.
  // Adjusting state during render on a value change, per React's "storing information from previous renders".
  const [prev, setPrev] = useState<Stats>();
  const [pop, setPop] = useState<{ n: number; key: number }>();
  const [flare, setFlare] = useState(0);
  if (data && data !== prev) {
    if (prev && data.xp > prev.xp) setPop({ n: data.xp - prev.xp, key: data.xp });
    if (prev && (data.streak.current > prev.streak.current || (data.streak.activeToday && !prev.streak.activeToday))) setFlare((f) => f + 1);
    setPrev(data);
  }

  return (
    <div className="flex shrink-0 items-center gap-2 font-display text-sm font-bold">
      <span className="relative flex items-center gap-1 rounded-md border border-gold/30 bg-gold/10 px-2.5 py-1 text-gold" title="Total XP">
        <Bolt />
        {data ? <CountUp value={data.xp} /> : "–"}
        <span className="text-gold/70">XP</span>
        <span role="status">
          {pop && (
            <span key={pop.key} className="xp-pop rounded-md bg-gold px-2 py-0.5 text-void shadow-[0_0_16px_var(--gold)]">
              +{pop.n} XP
            </span>
          )}
        </span>
      </span>
      <span
        className={`flex items-center gap-1 rounded-md border px-2.5 py-1 ${
          s?.activeToday ? "border-ember/40 bg-ember/10 text-ember" : "border-ink-700 bg-ink-850 text-ink-400"
        }`}
        title={s ? (s.activeToday ? "Streak extended today" : "Earn XP today to keep your streak") : "Streak"}
      >
        <span key={flare} className={flare ? "flame-flare" : s?.activeToday ? "flame-live" : undefined}>
          <Flame />
        </span>
        {s ? s.current : "–"}
        <span className="sr-only"> day streak</span>
      </span>
    </div>
  );
}
