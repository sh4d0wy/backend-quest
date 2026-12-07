import { execFileSync } from "node:child_process";
import { afterAll, describe, expect, it } from "vitest";
import { CONTAINER_LABEL, runSubmission, type Exercise } from "../src/index";

// Requires Docker and the node:24-alpine image (`docker pull node:24-alpine`).
const add: Exercise = {
  entry: "add",
  timeLimitMs: 1000,
  memoryLimitMb: 64,
  cases: [
    { args: [1, 2], expected: 3 },
    { args: [-5, 5], expected: 0 },
    { args: [100, 23], expected: 123, hidden: true },
  ],
};
const sol = (body: string) => `${body}\nmodule.exports = { add };`;

describe.concurrent("judge", () => {
  it("AC: correct solution, with logs captured", async () => {
    const r = await runSubmission(add, sol("function add(a, b) { console.log('hi', a); return a + b; }"));
    expect(r.verdict).toBe("AC");
    expect(r.passed).toBe(3);
    expect(r.cases[0]).toMatchObject({ verdict: "AC", actual: 3, logs: "hi 1\n" });
    expect(r.memoryKb).toBeGreaterThan(0);
  });

  it("AC: async function, deep-equal ignores key order", async () => {
    const ex: Exercise = { entry: "f", cases: [{ args: [2], expected: { b: [2], a: 1 } }] };
    const r = await runSubmission(ex, "exports.f = async (x) => ({ a: 1, b: [x] });");
    expect(r.verdict).toBe("AC");
  });

  it("WA: hides args/expected/actual of hidden cases", async () => {
    const r = await runSubmission(add, sol("function add(a, b) { return a - b; }"));
    expect(r.verdict).toBe("WA");
    expect(r.passed).toBe(0);
    expect(r.cases[0]).toMatchObject({ verdict: "WA", actual: -1, expected: 3 });
    expect(r.cases[2]).toEqual({ index: 2, hidden: true, verdict: "WA", timeMs: expect.any(Number) });
  });

  it("CE: syntax error", async () => {
    const r = await runSubmission(add, "function add(a, b) { return a + ; }");
    expect(r.verdict).toBe("CE");
    expect(r.compileError).toMatch(/SyntaxError/);
    expect(r.cases).toEqual([]);
  });

  it("RE: throw, with the error shown for visible cases", async () => {
    const r = await runSubmission(add, sol("function add() { throw new TypeError('boom'); }"));
    expect(r.verdict).toBe("RE");
    expect(r.cases[0].error).toMatch(/TypeError: boom/);
    expect(r.cases[2].error).toBeUndefined();
  });

  it("RE: entry not exported", async () => {
    const r = await runSubmission(add, "function add(a, b) { return a + b; }");
    expect(r.verdict).toBe("RE");
    expect(r.cases[0].error).toMatch(/module.exports.add is not a function/);
  });

  it("TLE: infinite loop, later cases still run", async () => {
    const r = await runSubmission(add, sol("function add(a, b) { if (a === 1) while (true) {} return a + b; }"));
    expect(r.verdict).toBe("TLE");
    expect(r.cases.map((c) => c.verdict)).toEqual(["TLE", "AC", "AC"]);
  });

  it("MLE: heap bomb", async () => {
    const r = await runSubmission(add, sol("function add() { const a = []; while (true) a.push(new Array(1e5).fill(Math.random())); }"));
    expect(r.verdict).toBe("MLE");
  });

  it("MLE: off-heap Buffer bomb hits the container limit", async () => {
    const r = await runSubmission(add, sol("function add() { const a = []; while (true) a.push(Buffer.alloc(16 * 1024 * 1024, 1)); }"));
    expect(r.verdict).toBe("MLE");
  });

  it("process.exit mid-run is RE for that case only", async () => {
    const r = await runSubmission(add, sol("function add(a, b) { if (a === 1) process.exit(0); return a + b; }"));
    expect(r.cases.map((c) => c.verdict)).toEqual(["RE", "AC", "AC"]);
    expect(r.cases[0].error).toMatch(/process\.exit/);
  });

  it("child_process: no network, read-only fs, pids limit", async () => {
    const ex: Exercise = { entry: "f", timeLimitMs: 5000, cases: [{ args: [], expected: ["blocked", "blocked", "blocked"] }] };
    const r = await runSubmission(ex, `
      const { execSync, spawn } = require('child_process');
      const t = (cmd) => { try { execSync(cmd, { stdio: 'ignore', timeout: 3000 }); return 'escaped: ' + cmd; } catch { return 'blocked'; } };
      exports.f = async () => {
        const out = [t('wget -q -T 2 -O- http://1.1.1.1'), t('touch /etc/pwned')];
        const procs = await Promise.all(Array.from({ length: 200 }, () => new Promise((ok) => {
          const p = spawn('sleep', ['30']);
          p.on('spawn', () => ok(1)).on('error', () => ok(0));
        })));
        const n = procs.reduce((a, b) => a + b, 0);
        out.push(n < 64 ? 'blocked' : 'spawned ' + n);
        return out;
      };`);
    expect(r.cases[0].actual).toEqual(["blocked", "blocked", "blocked"]);
    expect(r.verdict).toBe("AC");
  });

  it("TLE: worker blocked in execSync does not stall the sandbox", async () => {
    const t = Date.now();
    const r = await runSubmission(add, sol("function add() { require('child_process').execSync('sleep 60'); }"));
    expect(r.cases.map((c) => c.verdict)).toEqual(["TLE", "TLE", "TLE"]);
    expect(r.memoryKb).toBeGreaterThan(0); // harness finished on its own, not killed by the wall clock
    expect(Date.now() - t).toBeLessThan(12_000);
  });

  it("network: fetch is blocked", async () => {
    const ex: Exercise = { entry: "f", timeLimitMs: 5000, cases: [{ args: [], expected: "blocked" }] };
    const r = await runSubmission(ex, `exports.f = async () => {
      try { await fetch('http://1.1.1.1', { signal: AbortSignal.timeout(3000) }); return 'leaked'; } catch { return 'blocked'; }
    };`);
    expect(r.verdict).toBe("AC");
  });

  it("huge console output is truncated, verdict unaffected", async () => {
    const r = await runSubmission(add, sol("function add(a, b) { for (let i = 0; i < 20000; i++) console.log('x'.repeat(1000)); return a + b; }"));
    expect(r.verdict).toBe("AC");
    expect(r.cases[0].logs!.length).toBeLessThan(9000);
    expect(r.cases[0].logs).toMatch(/^x{1000}\n[\s\S]*output truncated/);
  });

  it("huge raw stdout (fd 1) is killed at the output cap", async () => {
    const r = await runSubmission(add, sol("function add() { const s = 'x'.repeat(65536); while (true) require('fs').writeSync(1, s); }"));
    expect(r.verdict).toBe("RE");
    expect(r.cases[0].error).toMatch(/output limit/);
  });

  it("rejects invalid tests.json instead of running", async () => {
    await expect(runSubmission({ entry: "1bad", cases: [] }, "")).rejects.toThrow(/Invalid tests.json/);
  });

  afterAll(() => {
    // Every container must be gone, including ones killed mid-run.
    const left = execFileSync("docker", ["ps", "-aq", "--filter", `label=${CONTAINER_LABEL}`], { encoding: "utf8" }).trim();
    expect(left).toBe("");
  });
});
