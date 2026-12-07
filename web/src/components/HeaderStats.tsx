"use client";

import useSWR from "swr";
import { fetcher, type Stats } from "./api";
import { Bolt, Flame } from "./ui";

export function HeaderStats() {
  const { data } = useSWR<Stats>("/api/stats", fetcher);
  const s = data?.streak;
  return (
    <div className="flex items-center gap-2 text-sm font-semibold">
      <span className="flex items-center gap-1 rounded-full bg-amber-400/10 px-3 py-1 text-amber-300" title="Total XP">
        <Bolt /> {data ? data.xp : "–"} XP
      </span>
      <span
        className={`flex items-center gap-1 rounded-full px-3 py-1 ${s?.activeToday ? "bg-orange-500/15 text-orange-400" : "bg-zinc-800 text-zinc-400"}`}
        title={s ? (s.activeToday ? "Streak extended today" : "Earn XP today to keep your streak") : "Streak"}
      >
        <Flame /> {s ? s.current : "–"}
        <span className="sr-only"> day streak</span>
      </span>
    </div>
  );
}
