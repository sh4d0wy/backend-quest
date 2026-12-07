import { expect, it } from "vitest";
import { runSubmission } from "../src/index";

// Own file: vitest runs each file in its own worker, so changing DOCKER_HOST here cannot leak into judge.test.ts.
it("throws (not a verdict) when the Docker daemon is unreachable", async () => {
  process.env.DOCKER_HOST = "unix:///nonexistent-judge-test.sock";
  try {
    const run = runSubmission({ entry: "f", cases: [{ args: [], expected: 1 }] }, "exports.f = () => 1;");
    await expect(run).rejects.toThrow(/Judge sandbox did not start.*nonexistent-judge-test\.sock/s);
  } finally {
    delete process.env.DOCKER_HOST;
  }
});
