---
'@ifc-lite/cli': patch
---

`export`, `clash`, `lca`, `georef fix` and `diff --by-content` share one check that refuses an output path naming the input file, by path or through a symlink or hard link. `export --out` and `--retained-report` had no such check, and `clash` and the retained OBJ-versus-report check compared paths only.

This means `export m.ifc --format ifc --out m.ifc` no longer rewrites a model in place; write to a new path instead.
