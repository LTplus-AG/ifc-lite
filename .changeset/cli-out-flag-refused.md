---
"@ifc-lite/cli": patch
---

Commands that take `--out` now refuse an `--out` that cannot be what was meant,
with exit 1 and nothing written: no path (`export m.ifc --out`, which wrote to
stdout), an empty path (`--out "$UNSET"`, which also wrote to stdout), a path
that is the next flag (`--out --type IfcWall`, which wrote a file named
`--type` and dropped the filter; any value starting with `-` counts as the
next option, including a global flag such as `--out --quiet x.ifc`), and a
repeated `--out`, which kept the first. Previously all of these exited 0.
`storey --json` reports these refusals as JSON, like its other refusals.
`--help`/`-h` and `--version`/`-v` are still answered first wherever they
appear, so `--out -v` prints the version and writes nothing.

`--out=path` now means `--out path`: it used to be ignored, so `--out=x.csv`
wrote to stdout and created nothing. `ext keygen`, `ext pack`, `ext sign` and
`layer bake` accept their documented `--out` instead of refusing it; the other
`ext`/`layer` subcommands still refuse it, as they write no file. `lod`,
`convert`, `mutate`, `simplify`, `anonymize`, `diagnose-geometry`,
`generate-spaces`, `delivery`, `create`, `bcf` and `ext keygen|pack|sign` no
longer read a flag's value as their input when the flag comes first
(`convert --out new.ifc m.ifc` read `new.ifc`, `create --out w.ifc wall` read
`w.ifc` as the element type); the other commands that take `--out` already
skipped value flags.
