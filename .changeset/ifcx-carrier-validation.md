---
"@ifc-lite/ifcx": major
---

Keep the stored geometry and report invalid type overrides, inherited key conflicts and mismatched baked mesh digests before dispatching parametric evaluation.

**Breaking change** — IFCX composition and `PathEntry.hierarchicalPaths` now enforce expansion limits. Excessive template or nested alias expansion can raise `RangeError` during composition. Reading a very large alias list can also raise `RangeError` instead of returning an incomplete list. For a known path, use `pathIndex.resolvePath(path)` to avoid enumerating aliases. See the parsing guide for the limits.
