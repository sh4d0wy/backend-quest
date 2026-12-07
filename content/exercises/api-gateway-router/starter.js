/**
 * @param {{ routes: Array<{ methods: string[], path: string, upstream: string, stripPrefix?: string, auth: boolean }>,
 *           apiKeys: Record<string, string> }} config
 * @param {Array<{ method: string, path: string, headers: Record<string, string> }>} requests
 * @returns {Array} one result per request:
 *   { status: 404 } | { status: 405, allow: string[] } | { status: 401 }
 *   | { forward: string, params: Record<string, string>, headers: Record<string, string> }
 */
function routeRequests(config, requests) {
  return requests.map((req) => {
    // Naive first attempt: exact string match on the path. Many cases are not handled yet.
    const route = config.routes.find((r) => r.path === req.path && r.methods.includes(req.method));
    if (!route) return { status: 404 };
    // TODO: path params, wildcards, most-specific route, 405, auth, header rules, stripPrefix, query string
    return { forward: route.upstream + req.path, params: {}, headers: req.headers };
  });
}

module.exports = { routeRequests };
