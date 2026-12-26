---
"@ifc-lite/cli": minor
---

Add semantic three-way Git merge driver for `.ifc` files (`ifc-lite git-merge`), aligning `base`, `ours`, and `theirs` by `GlobalId` and content, applying copy-on-write isolation for shared property/quantity sets, renumbering merged STEP IDs sequentially (`#1..#N`), and running an independent post-merge verification pass before writing output (failing closed without modifying the working tree if any checked edit or reference cannot be verified). Standard Git merge-driver exit codes: `0` clean merge, `1` conflict report, `2` fatal input/schema/encoding/unit/limit refusal.
