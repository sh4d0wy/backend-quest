// Reference solution: never shown to the learner.
const MAX_KEY_LENGTH = 255;

// Deterministic JSON with sorted object keys, so key order never matters but types and array order do.
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v !== null && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function run(options, ops) {
  const { ttlMs, lockTimeoutMs } = options;
  const records = new Map(); // `${scope}\u0000${key}` -> record

  const validKey = (key) => typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH;
  const id = (scope, key) => scope + '\u0000' + key;
  // Returns the live record, deleting it first if it has expired.
  const live = (scope, key, now) => {
    const r = records.get(id(scope, key));
    if (r && now >= r.createdAt + ttlMs) {
      records.delete(id(scope, key));
      return undefined;
    }
    return r;
  };

  return ops.map((op) => {
    const [name, scope, key] = op;
    if (name === 'begin') {
      const [, , , payload, now] = op;
      if (!validKey(key)) return { type: 'invalid' };
      const hash = canonical(payload);
      const r = live(scope, key, now);
      if (!r) {
        records.set(id(scope, key), { hash, state: 'in_progress', createdAt: now, lockedAt: now });
        return { type: 'execute' };
      }
      if (r.hash !== hash) return { type: 'mismatch' };
      if (r.state === 'completed') return { type: 'replay', status: r.status, body: r.body };
      if (now - r.lockedAt >= lockTimeoutMs) {
        r.lockedAt = now;
        return { type: 'execute' };
      }
      return { type: 'in_progress' };
    }
    if (name === 'complete') {
      const [, , , status, body, now] = op;
      if (!validKey(key)) return false;
      const r = live(scope, key, now);
      if (!r || r.state !== 'in_progress') return false;
      Object.assign(r, { state: 'completed', status, body });
      return true;
    }
    if (name === 'fail') {
      const [, , , now] = op;
      if (!validKey(key)) return false;
      const r = live(scope, key, now);
      if (!r || r.state !== 'in_progress') return false;
      records.delete(id(scope, key));
      return true;
    }
    throw new Error('unknown op ' + name);
  });
}

module.exports = { run };
