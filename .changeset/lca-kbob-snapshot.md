---
"@ifc-lite/lca": minor
---

Bundle KBOB 9.0 as `@ifc-lite/lca/datasets/kbob-2009-1-2022-v9.0.json`, with the converter that produced it, so the package works offline and without an lcadata.ch key. The lexical matcher now treats synonym terms as alternatives, weighs every synonym key the same, ignores grade and product ids, and uses the element type as a soft hint, not a filter. On the new matching benchmark it scores 56/56 on the tuned cases and 14/20 on held-out names (none tuned on them).
