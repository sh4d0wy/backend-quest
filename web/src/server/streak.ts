// Streak day boundary: midnight in STREAK_TZ (IANA zone name), default the server machine's local zone (D13).
// An invalid STREAK_TZ throws a RangeError here, at startup.
export const TIME_ZONE = process.env.STREAK_TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

// en-CA formats dates as YYYY-MM-DD.
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
export const dayOf = (d: Date = new Date()) => fmt.format(d);

export const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

/** Current/longest run of consecutive days. The current streak survives until today ends, so a run ending yesterday still counts. */
export function computeStreak(days: string[], today: string) {
  const nums = [...new Set(days.map(dayNumber))].sort((a, b) => a - b);
  let run = 0;
  let longest = 0;
  nums.forEach((n, i) => {
    run = i > 0 && n - nums[i - 1] === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  const gap = nums.length ? dayNumber(today) - nums[nums.length - 1] : Infinity;
  return { current: gap === 0 || gap === 1 ? run : 0, longest, activeToday: gap === 0 };
}
