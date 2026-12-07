/**
 * @param {Array<{ name: string, root: string, deps: string[], public: string[] }>} modules
 * @param {Array<[string, string]>} imports  each item is [fromFile, toFile]
 * @returns {{ violations: Array<{ rule: "dependency" | "privacy", from: string, to: string }>, cycles: string[] }}
 */
function checkBoundaries(modules, imports) {
  const violations = [];
  // TODO: find the module that owns each file, then apply the dependency and privacy rules.

  const cycles = [];
  // TODO: list every module that is part of a cycle in the declared `deps` graph, sorted.

  return { violations, cycles };
}

module.exports = { checkBoundaries };
