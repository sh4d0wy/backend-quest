---
title: Module Boundary Checker
slug: module-boundary-checker
chapter: modular-monolith
difficulty: medium
xp: 50
---

## Problem

Your team runs a [modular monolith](/chapters/modular-monolith). Boundaries only hold if CI enforces them, so you're writing the core of a static checker in the spirit of Shopify's Packwerk: given the declared modules and every import in the codebase, report boundary violations and dependency cycles.

Implement `checkBoundaries(modules, imports)` and return `{ violations, cycles }`.

### Input

`modules` is an array of objects:

| Field | Meaning |
|-------|---------|
| `name` | Unique module name, e.g. `"orders"` (letters, digits and `-`). |
| `root` | The module's directory, e.g. `"src/orders"`. Forward slashes, no leading or trailing `/`. |
| `deps` | Names of the modules this module is allowed to import from. May contain names that are not declared modules (typos, deleted modules): ignore those entries everywhere. |
| `public` | The module's public files, as paths **relative to `root`**, e.g. `["index.ts", "events.ts"]`. |

`imports` is an array of `[fromFile, toFile]` pairs: file `fromFile` imports file `toFile`. Paths are full paths from the repository root, e.g. `"src/orders/service.ts"`, in the same format as `root`.

### File ownership

A file belongs to module `M` if its path starts with `M.root + "/"`. Modules can be nested (`src/billing` and `src/billing/invoices`): a file belongs to the module with the **longest** matching root. A file that matches no root belongs to no module (shared code).

Note that `src/bill` is not a prefix of `src/billing/x.ts` in this sense: matching is by whole path segments.

### Rules

Check every import in input order. Let `S` be the owner of `fromFile` and `T` the owner of `toFile`.

- If `toFile` belongs to no module, the import is allowed.
- If `S` and `T` are the same module, the import is allowed.
- Otherwise check two rules, and report a violation for each one that fails, `dependency` first:
  1. **`dependency`**: `S` exists and `T.name` is not in `S.deps`. (Code outside every module, such as the app's bootstrap file, has no declared dependencies and is exempt from this rule.)
  2. **`privacy`**: `toFile` is not one of `T`'s public files (`T.root + "/" + p` for `p` in `T.public`). This applies to imports from shared code too.

A violation is `{ "rule": "dependency" | "privacy", "from": fromFile, "to": toFile }`. Duplicate imports are reported once per occurrence.

### Cycles

Consider the directed graph where each module has an edge to every declared module in its `deps`. `cycles` is the sorted list (JavaScript's default `Array.prototype.sort()`) of every module that lies **on** a cycle: it can reach itself by following one or more edges. A module that lists itself in `deps` is on a cycle. A module that only *leads into* a cycle is not.

## Example

```js
checkBoundaries(
  [
    { name: "orders",   root: "src/orders",   deps: ["payments"], public: ["index.ts"] },
    { name: "payments", root: "src/payments", deps: ["orders"],   public: ["index.ts"] },
    { name: "catalog",  root: "src/catalog",  deps: [],           public: ["index.ts"] },
  ],
  [
    ["src/orders/place-order.ts", "src/payments/index.ts"],    // allowed
    ["src/orders/place-order.ts", "src/payments/db/repo.ts"],  // private file
    ["src/orders/place-order.ts", "src/catalog/index.ts"],     // undeclared dependency
    ["src/orders/place-order.ts", "src/lib/money.ts"],         // shared code: allowed
  ],
);
// => {
//   violations: [
//     { rule: "privacy",    from: "src/orders/place-order.ts", to: "src/payments/db/repo.ts" },
//     { rule: "dependency", from: "src/orders/place-order.ts", to: "src/catalog/index.ts" },
//   ],
//   cycles: ["orders", "payments"],
// }
```

## Constraints

- `1 <= modules.length <= 300`, `0 <= imports.length <= 5000`.
- Roots are unique. Module names are unique.
- Return plain objects and arrays; results are compared as JSON, so key order inside a violation doesn't matter but array order does.

## Hints

- Ownership is a longest-prefix match. Make sure the prefix ends at a `/`.
- "On a cycle" is a strongly-connected-components question. Tarjan's or Kosaraju's algorithm works, and with at most 300 modules so does a simple "can this module reach itself?" search from each module.
