// Reference solution: never shown to the learner.
const KIND = { static: 0, param: 1, wildcard: 2 };

function compile(route, index) {
  const segs = route.path.split('/').filter(Boolean).map((s) =>
    s === '*' ? { kind: 'wildcard' } : s.startsWith(':') ? { kind: 'param', name: s.slice(1) } : { kind: 'static', value: s });
  const strip = route.stripPrefix ? route.stripPrefix.split('/').filter(Boolean).length : 0;
  return { ...route, index, segs, kinds: segs.map((s) => KIND[s.kind]), strip };
}

// Resolve "." and ".." like a URL parser, so "/public/../admin" can't sneak past a route's auth.
function normalize(path) {
  const out = [];
  for (const s of path.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return out;
}

function match(route, segs) {
  const params = {};
  for (let i = 0; i < route.segs.length; i++) {
    const p = route.segs[i];
    if (p.kind === 'wildcard') { params['*'] = segs.slice(i).join('/'); return params; }
    if (i >= segs.length) return null;
    if (p.kind === 'param') params[p.name] = segs[i];
    else if (p.value !== segs[i]) return null;
  }
  return segs.length === route.segs.length ? params : null;
}

// Negative when a is more specific: static < param < wildcard, segment by segment; a prefix beats a longer pattern.
function compareSpecificity(a, b) {
  for (let i = 0; i < Math.min(a.kinds.length, b.kinds.length); i++) {
    if (a.kinds[i] !== b.kinds[i]) return a.kinds[i] - b.kinds[i];
  }
  return a.kinds.length - b.kinds.length || a.index - b.index;
}

function routeRequests(config, requests) {
  const routes = config.routes.map(compile);
  return requests.map((req) => {
    const q = req.path.indexOf('?');
    const query = q === -1 ? '' : req.path.slice(q);
    const segs = normalize(q === -1 ? req.path : req.path.slice(0, q));

    const candidates = [];
    for (const r of routes) {
      const params = match(r, segs);
      if (params) candidates.push({ r, params });
    }
    if (candidates.length === 0) return { status: 404 };
    const allowed = candidates.filter((c) => c.r.methods.includes(req.method));
    if (allowed.length === 0) {
      return { status: 405, allow: [...new Set(candidates.flatMap((c) => c.r.methods))].sort() };
    }
    const { r, params } = allowed.sort((x, y) => compareSpecificity(x.r, y.r))[0];

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) headers[name.toLowerCase()] = value;
    const apiKey = headers['x-api-key'];
    delete headers['x-api-key'];
    delete headers['x-consumer']; // never trust an identity header the client sent
    if (r.auth) {
      if (typeof apiKey !== 'string' || !Object.hasOwn(config.apiKeys, apiKey)) return { status: 401 };
      headers['x-consumer'] = config.apiKeys[apiKey];
    }
    return { forward: r.upstream + '/' + segs.slice(r.strip).join('/') + query, params, headers };
  });
}

module.exports = { routeRequests };
