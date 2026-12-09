// LeetCode's public, unofficial GraphQL (D29): the ~20 most recent accepted submissions of a username. No credentials.
// Pure (no DB import) so node:test can load it; the DB side of the sync is in leetcode-sync.ts.
export const USERNAME = /^[A-Za-z0-9_-]{1,40}$/;
export const RECENT_LIMIT = 20;
const QUERY = "query recentAcSubmissions($username: String!, $limit: Int!) { recentAcSubmissionList(username: $username, limit: $limit) { titleSlug timestamp } }";

export type RecentAc = { titleSlug: string; at: Date };

/** Validates LeetCode's answer (trust boundary). Throws a learner-readable message on GraphQL errors or an unexpected shape. */
export function parseRecentAc(json: unknown): RecentAc[] {
  if (typeof json !== "object" || json === null) throw new Error("LeetCode answered with an unexpected response");
  const { data, errors } = json as { data?: { recentAcSubmissionList?: unknown }; errors?: { message?: unknown }[] };
  if (Array.isArray(errors) && errors.length) {
    const msg = errors.map((e) => e?.message).filter((m) => typeof m === "string").join("; ");
    throw new Error(`LeetCode: ${msg || "unknown GraphQL error"}`);
  }
  const list = data?.recentAcSubmissionList;
  if (!Array.isArray(list)) throw new Error("LeetCode answered without recentAcSubmissionList (did the API change?)");
  return list.map((s: { titleSlug?: unknown; timestamp?: unknown }) => {
    if (typeof s?.titleSlug !== "string" || typeof s.timestamp !== "string" || !/^\d+$/.test(s.timestamp)) {
      throw new Error("LeetCode answered with a submission missing titleSlug/timestamp (did the API change?)");
    }
    return { titleSlug: s.titleSlug, at: new Date(Number(s.timestamp) * 1000) };
  });
}

export async function fetchRecentAc(username: string): Promise<RecentAc[]> {
  let res: Response;
  try {
    res = await fetch("https://leetcode.com/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Referer: "https://leetcode.com", "User-Agent": "Mozilla/5.0 (compatible; course-app)" },
      body: JSON.stringify({ query: QUERY, variables: { username, limit: RECENT_LIMIT } }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error((e as Error).name === "TimeoutError" ? "LeetCode did not answer within 10 s" : `Could not reach LeetCode: ${(e as Error).message}`);
  }
  if (!res.ok) throw new Error(`LeetCode answered HTTP ${res.status}`);
  const json: unknown = await res.json().catch(() => null);
  if (json === null) throw new Error("LeetCode answered with a non-JSON body");
  return parseRecentAc(json);
}
