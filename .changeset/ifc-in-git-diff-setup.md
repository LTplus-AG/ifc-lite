---
"@ifc-lite/cli": minor
---

Add Git external diff driver and setup commands (`ifc-lite git-diff` and `ifc-lite git-setup`) for tracking `.ifc` files in standard Git repositories:

- **`ifc-lite git-diff`**: element-level semantic diff (attributes, properties, quantities, materials, type assignments, classifications, spatial containment, GlobalId content matches, and IFC Z-up geometry/placement) supporting Git's 1/7/9-argument external diff calling conventions and direct two-file comparison, with bounded input/ZIP limits, lossless Latin-1 decoding, and sanitized terminal output.
- **`ifc-lite git-setup`**: prints `.gitattributes` (`*.ifc diff=ifc`) and Git config (`diff.ifc.command`) snippets by default, and writes them only when `--write` is passed (refusing symlinks, conflicting existing Git `diff` attributes via `git check-attr`, and differing `diff.ifc.command` values unless `--force` is passed).
