"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import useSWR, { mutate } from "swr";
import { DSA_WEEKEND, fetcher, type LeetCodeAccount, postJson, putJson, type SyncResult } from "./api";
import { Bolt } from "./ui";

const ACCOUNT = "/api/leetcode";
const STALE_MS = 5 * 60_000;

/** Revalidate everything a problem mark can change: stats, chapter list/detail, problem books, the account, the 90-day plan. */
export const refreshProgress = () =>
  mutate((key) => typeof key === "string" && /^\/api\/(stats|chapters|categories|leetcode|plan)\b/.test(key));

// Toast store: one message at a time, rendered once by <SyncToast /> in the site layout.
let toast: { text: string; id: number } | null = null;
const listeners = new Set<() => void>();
function showToast(text: string) {
  const t = (toast = { text, id: Date.now() });
  listeners.forEach((l) => l());
  setTimeout(() => {
    if (toast === t) {
      toast = null;
      listeners.forEach((l) => l());
    }
  }, 5000);
}

// One sync at a time app-wide, so StrictMode double effects and several mounted callers share a request.
let inflight: Promise<void> | null = null;
let lastAutoAttempt = 0;

/** POST /api/leetcode/sync, then refresh; failures (502) only land in the account's `lastError`. */
export function syncLeetCode(): Promise<void> {
  inflight ??= postJson<SyncResult>(`${ACCOUNT}/sync`)
    .then((r) => {
      if (r.matched.length) showToast(`Synced: ${r.matched.length} new problem${r.matched.length === 1 ? "" : "s"}, +${r.xpAwarded} XP`);
    })
    .catch(() => {})
    .finally(() => {
      inflight = null;
      refreshProgress();
    });
  return inflight;
}

const stale = (a: LeetCodeAccount) => !!a.username && (!a.syncedAt || Date.now() - Date.parse(a.syncedAt) > STALE_MS);

/** Sync on mount when linked and the last sync is older than 5 minutes; at most one attempt per 5 minutes, even if it failed. */
export function useLeetCodeAutoSync(enabled = true) {
  const { data } = useSWR<LeetCodeAccount>(enabled ? ACCOUNT : null, fetcher);
  useEffect(() => {
    if (!data || !stale(data) || inflight || Date.now() - lastAutoAttempt < STALE_MS) return;
    lastAutoAttempt = Date.now();
    syncLeetCode();
  }, [data]);
  return data;
}

export function SyncToast() {
  const t = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => toast,
    () => null,
  );
  return (
    <div role="status" className="pointer-events-none fixed right-4 bottom-4 z-40">
      {t && (
        <div key={t.id} className="stamp flex items-center gap-2 rounded-lg bg-gold px-4 py-2.5 font-display font-bold text-void shadow-[0_0_24px_var(--gold)]">
          <Bolt /> {t.text}
        </div>
      )}
    </div>
  );
}

function ago(iso: string) {
  const s = Math.round((Date.now() - Date.parse(iso)) / 1000);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (s < 60) return "just now";
  if (s < 3600) return rtf.format(-Math.round(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.round(s / 3600), "hour");
  return rtf.format(-Math.round(s / 86400), "day");
}

/** Link a LeetCode username (no password, no cookie), show sync status, sync on demand. */
export function LeetCodePanel() {
  const account = useLeetCodeAutoSync();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();

  async function save(username: string | null) {
    setBusy(true);
    setErr(undefined);
    try {
      await mutate(ACCOUNT, await putJson<LeetCodeAccount>(ACCOUNT, { username }), { revalidate: false });
      setName("");
      refreshProgress(); // linking syncs on the server
      mutate(DSA_WEEKEND); // `linked` gates the DSA weekend test (Start, polling); not in refreshProgress, which runs after every 15 s check
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    setBusy(true);
    await syncLeetCode();
    setBusy(false);
  }

  const btn =
    "rounded-md border border-signal/40 px-3 py-1.5 font-display text-sm font-semibold text-signal transition-colors hover:bg-signal/10 disabled:opacity-50";

  return (
    <div className="rounded-lg border border-ink-700 bg-ink-900/60 p-4">
      <p className="font-display text-xs font-bold tracking-[0.2em] text-ink-400 uppercase">LeetCode sync</p>
      {!account ? (
        <p className="mt-2 text-sm text-ink-400">Loading…</p>
      ) : account.username ? (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span>
              Linked as{" "}
              <a
                href={`https://leetcode.com/u/${encodeURIComponent(account.username)}/`}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-ink-100 underline underline-offset-2 hover:text-signal"
              >
                {account.username}
                <span className="sr-only"> (opens LeetCode in a new tab)</span>
              </a>
            </span>
            <span className="text-ink-400">{account.syncedAt ? `Last synced ${ago(account.syncedAt)}` : "Not synced yet"}</span>
            <span className="ml-auto flex gap-2">
              <button type="button" onClick={syncNow} disabled={busy} className={btn}>
                {busy ? "Syncing…" : "Sync now"}
              </button>
              <button
                type="button"
                onClick={() => save(null)}
                disabled={busy}
                className="rounded-md px-3 py-1.5 text-sm text-ink-400 transition-colors hover:bg-ink-850 hover:text-ink-100 disabled:opacity-50"
              >
                Unlink
              </button>
            </span>
          </div>
          {account.lastError && (
            <p role="alert" className="mt-2 text-sm text-warn">
              Last sync failed: {account.lastError}. Manual ticking still works.
            </p>
          )}
        </>
      ) : (
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(name.trim());
          }}
        >
          <label htmlFor="lc-username" className="sr-only">
            LeetCode username
          </label>
          <input
            id="lc-username"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="LeetCode username"
            required
            maxLength={40}
            pattern="[A-Za-z0-9_\-]{1,40}"
            title="Letters, digits, _ and - only"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 rounded-md border border-ink-700 bg-void px-3 py-1.5 font-mono text-sm text-ink-100 placeholder:text-ink-500"
          />
          <button type="submit" disabled={busy} className={btn}>
            {busy ? "Linking…" : "Link"}
          </button>
        </form>
      )}
      {err && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {err}
        </p>
      )}
      <p className="mt-2 text-xs text-ink-500">
        Username only, never a password. LeetCode only shows your ~20 most recent accepted solves, so tick older ones by hand.
      </p>
    </div>
  );
}
