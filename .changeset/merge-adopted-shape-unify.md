---
"@ifc-lite/export": patch
---

Merged STEP export now updates a kept product's tracked placement and representation slots when it adopts a repeat's shape (#12265), so later copies compare against the adopted shape instead of the original unset `$` slot (#13132). Both the emit pass and the empty-container drop planner share the updated shape slots across TypeScript and Rust.
