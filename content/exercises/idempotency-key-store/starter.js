/**
 * @param {{ ttlMs: number, lockTimeoutMs: number }} options
 * @param {Array<Array>} ops  each op is one of:
 *   ["begin",    scope, key, payload, now]
 *   ["complete", scope, key, status, body, now]
 *   ["fail",     scope, key, now]
 * @returns {Array} one result per op, in order
 */
function run(options, ops) {
  const results = [];
  for (const op of ops) {
    switch (op[0]) {
      case 'begin':
        // TODO: return { type: "execute" | "replay" | "in_progress" | "mismatch" | "invalid", ... }
        results.push(null);
        break;
      case 'complete':
        // TODO: return true if the response was stored, else false
        results.push(null);
        break;
      case 'fail':
        // TODO: return true if the key was released, else false
        results.push(null);
        break;
    }
  }
  return results;
}

module.exports = { run };
