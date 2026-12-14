---
"@ifc-lite/lca": minor
"@ifc-lite/cli": minor
---

Publish `@ifc-lite/lca` and add `ifc-lite lca <file>` to calculate per-material and total GWP, UBP, and primary energy impacts against KBOB data with text, JSON, and CSV output. The package ships no KBOB data: `lcadataSource` reads an edition from lcadata.ch (`/api/kbob/datasets/<edition>`, by full key such as `2009-1-2022-v9.0`, KBOB label such as `9.0`, or `current`, over https). The CLI uses KBOB 2009/1:2022 v9.0 (`2009-1-2022-v9.0`) by default, caches it in the user cache directory, and takes `--edition` for another edition and `--dataset <file>` for offline use. Automatic KBOB matches are marked `auto` with their score, and `--assign MATERIAL=CODE` and `--min-score N` override them.
