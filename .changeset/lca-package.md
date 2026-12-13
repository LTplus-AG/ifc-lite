---
"@ifc-lite/lca": minor
---

New package for life cycle assessment. It reads a KBOB edition from lcadata.ch (or a bundled copy), matches authored material names to KBOB entries, and calculates GWP, UBP and primary energy per element and material. What-if overrides swap a material's factor and scale its quantity. Shares that cannot be quantified are reported, never counted as zero.

An override that swaps a material's code is a what-if: a supplied `kg` is the old material's mass, so the row uses geometry times the new material's mass basis, or reports `unit-mismatch` when there is no geometry. Set `correction: true` when the matched code was simply wrong. The element type ranks candidates; it no longer filters them out.
