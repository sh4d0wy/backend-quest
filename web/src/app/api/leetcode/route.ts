import { ApiError, route } from "@/server/http";
import { USERNAME } from "@/server/leetcode";
import { getAccount, setUsername, syncLeetCode } from "@/server/leetcode-sync";

export const GET = route(getAccount);

export const PUT = route(async (req) => {
  const body: unknown = await req.json().catch(() => null);
  const username = (body as { username?: unknown } | null)?.username;
  if (username !== null && (typeof username !== "string" || !USERNAME.test(username))) {
    throw new ApiError(400, "bad_request", "Body must be JSON { username: string | null }, username 1-40 of A-Z a-z 0-9 _ -");
  }
  await setUsername(username);
  if (username) {
    try {
      await syncLeetCode();
    } catch (e) {
      // A LeetCode failure is already stored as lastError; the link itself succeeded.
      if (!(e instanceof ApiError && e.code === "leetcode_unavailable")) throw e;
    }
  }
  return getAccount();
});
