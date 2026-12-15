---
"@ifc-lite/lca": minor
---

The lexical matcher now treats synonym terms as alternatives, weighs every synonym key the same, ignores grade and product ids, and uses the element type as a soft hint, not a filter. On the new matching benchmark it scores 56/56 on the tuned cases and 14/20 on held-out names (none tuned on them).
