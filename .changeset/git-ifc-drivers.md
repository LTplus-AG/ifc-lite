---
"@ifc-lite/cli": minor
---

Add Git diff, three-way merge, and setup drivers for `.ifc` files (`ifc-lite git-diff`, `ifc-lite git-merge`, `ifc-lite git-setup`), reusing `@ifc-lite/diff` and `@ifc-lite/merge` for GlobalId/content matching, per-element diffs, three-way conflict reporting with Git exit codes, and sequential STEP ID renumbering. Changes a merge cannot carry over safely are reported as conflicts, and branches with different project units are refused.
