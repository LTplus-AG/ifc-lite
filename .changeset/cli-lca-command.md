---
"@ifc-lite/lca": minor
"@ifc-lite/cli": minor
---

Publish `@ifc-lite/lca` and add `ifc-lite lca <file>` to calculate per-material and total GWP, UBP, and primary energy impacts against KBOB data with text, JSON, and CSV output. The package ships no KBOB data: `lcadataSource` reads an edition from lcadata.ch (`/api/kbob/datasets/<edition>`, by KBOB label such as `9.0` or `current`), and the CLI caches it in the user cache directory, with `--dataset <file>` for offline use. Automatic KBOB matches are marked `auto` with their score, and `--assign MATERIAL=CODE` and `--min-score N` override them.
