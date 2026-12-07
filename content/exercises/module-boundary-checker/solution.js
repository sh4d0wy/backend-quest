// Reference solution: never shown to the learner.
function checkBoundaries(modules, imports) {
  const byName = new Map(modules.map((m) => [m.name, m]));

  // Longest root that is a whole-segment prefix of the file path wins (nested modules).
  const ownerOf = (file) => {
    let best = null;
    for (const m of modules) {
      if (file.startsWith(m.root + '/') && (!best || m.root.length > best.root.length)) best = m;
    }
    return best;
  };

  const violations = [];
  for (const [from, to] of imports) {
    const target = ownerOf(to);
    if (!target) continue; // shared code outside every module
    const source = ownerOf(from);
    if (source === target) continue;
    if (source && !source.deps.includes(target.name)) violations.push({ rule: 'dependency', from, to });
    if (!target.public.some((p) => target.root + '/' + p === to)) violations.push({ rule: 'privacy', from, to });
  }

  // Tarjan's SCC: a module is cyclic if its SCC has 2+ members or it depends on itself.
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [], cyclic = [];
  let next = 0;
  const edges = (m) => m.deps.filter((d) => byName.has(d));
  const visit = (name) => {
    index.set(name, next); low.set(name, next); next++;
    stack.push(name); onStack.add(name);
    for (const d of edges(byName.get(name))) {
      if (!index.has(d)) { visit(d); low.set(name, Math.min(low.get(name), low.get(d))); }
      else if (onStack.has(d)) low.set(name, Math.min(low.get(name), index.get(d)));
    }
    if (low.get(name) === index.get(name)) {
      const scc = [];
      let x;
      do { x = stack.pop(); onStack.delete(x); scc.push(x); } while (x !== name);
      if (scc.length > 1 || byName.get(name).deps.includes(name)) cyclic.push(...scc);
    }
  };
  for (const m of modules) if (!index.has(m.name)) visit(m.name);

  return { violations, cycles: cyclic.sort() };
}

module.exports = { checkBoundaries };
