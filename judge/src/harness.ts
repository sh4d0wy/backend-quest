// Runs INSIDE the sandbox container as `node -e HARNESS`. Kept as a plain-JS string so the
// Next.js bundler never rewrites it. No backticks or "${" allowed inside.
//
// stdin: {"nonce", "code", "entry", "args": [[...], ...], "timeLimitMs", "memoryLimitMb"}
// stdout: lines "<nonce>{json}": {"started"} first, then {"ce"} | {"i","v","timeMs","json","error","logs"} per case | {"maxRssKb"} at the end.
// Only these nonce-prefixed lines are trusted; the solution cannot know the nonce.
export const HARNESS = String.raw`
const fs = require('node:fs');
const vm = require('node:vm');
const { Worker } = require('node:worker_threads');
const LOG_CAP = 8192;

function workerMain() {
  const { workerData, parentPort } = require('node:worker_threads');
  const { performance } = require('node:perf_hooks');
  (async () => {
    const mod = require('/work/solution.js');
    const fn = mod && mod[workerData.entry];
    if (typeof fn !== 'function') {
      throw new Error('module.exports.' + workerData.entry + ' is not a function. End your file with: module.exports = { ' + workerData.entry + ' };');
    }
    const t0 = performance.now();
    const value = await fn(...workerData.args);
    const timeMs = performance.now() - t0;
    let json;
    try { json = JSON.stringify(value); } catch (e) { throw new Error('Return value is not JSON-serializable: ' + e.message); }
    // Worker stdio is acked by the parent, so these callbacks fire once earlier console output was delivered.
    await new Promise((r) => process.stdout.write('', r));
    await new Promise((r) => process.stderr.write('', r));
    parentPort.postMessage({ timeMs, json: json === undefined ? 'null' : json });
  })();
}

function runCase(job, args) {
  return new Promise((resolve) => {
    let logs = '';
    let seen = 0;
    let result = null;
    let settled = false;
    const limit = job.timeLimitMs;
    const w = new Worker('(' + workerMain + ')()', {
      eval: true,
      workerData: { entry: job.entry, args },
      stdout: true,
      stderr: true,
      resourceLimits: { maxOldGenerationSizeMb: job.memoryLimitMb },
    });
    const onLog = (d) => { seen += d.length; if (logs.length < LOG_CAP) logs += d; };
    w.stdout.on('data', onLog);
    w.stderr.on('data', onLog);
    const done = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      r.logs = seen > LOG_CAP ? logs.slice(0, LOG_CAP) + '\n[output truncated]' : logs;
      resolve(r);
      // Not awaited: a thread blocked in a sync syscall (execSync) cannot be terminated; process.exit at the end ends it.
      w.terminate();
    };
    // Grace covers worker startup + module load; the worker measures the call itself.
    const timer = setTimeout(() => done({ v: 'TLE', error: 'Time limit exceeded (' + limit + ' ms)' }), limit + 1000);
    w.on('message', (m) => {
      result = m;
      // Finish now even if timers the solution left behind keep the worker alive.
      done(m.timeMs > limit
        ? { v: 'TLE', timeMs: m.timeMs, error: 'Time limit exceeded (' + limit + ' ms)' }
        : { v: 'OK', timeMs: m.timeMs, json: m.json });
    });
    w.on('error', (e) => done(e && e.code === 'ERR_WORKER_OUT_OF_MEMORY'
      ? { v: 'MLE', error: 'Memory limit exceeded (' + job.memoryLimitMb + ' MB heap)' }
      : { v: 'RE', error: String((e && e.stack) || e).slice(0, 4096) }));
    w.on('exit', (code) => { if (!result) done({ v: 'RE', error: 'Exited before returning a value (process.exit(' + code + ') called?)' }); });
  });
}

async function main(input) {
  const job = JSON.parse(input);
  const out = (o) => fs.writeSync(1, job.nonce + JSON.stringify(o) + '\n');
  out({ started: true }); // before any solution code runs: tells the host the sandbox itself is up
  try {
    vm.compileFunction(job.code, ['exports', 'require', 'module', '__filename', '__dirname'], { filename: 'solution.js' });
  } catch (e) {
    out({ ce: String((e && e.stack) || e).slice(0, 4096) });
    process.exit(0);
  }
  fs.writeFileSync('/work/solution.js', job.code);
  for (let i = 0; i < job.args.length; i++) out(Object.assign({ i }, await runCase(job, job.args[i])));
  out({ maxRssKb: process.resourceUsage().maxRSS });
  // process.exit would join worker threads still blocked in a sync syscall (execSync) and hang.
  // SIGKILL needs a non-PID-1 node, hence docker run --init. stdout was written synchronously.
  process.kill(process.pid, 'SIGKILL');
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => main(input));
`;
