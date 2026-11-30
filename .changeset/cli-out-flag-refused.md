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

`--name=value` now works for every long flag (`--out=x.csv`, `--format=csv`):
it used to be ignored, so `--out=x.csv` wrote to stdout and created nothing.
`ext` and `layer` accept their documented `--out` again instead of refusing it.
`lod`, `convert`, `mutate`, `simplify`, `anonymize`, `diagnose-geometry`,
`generate-spaces` and `delivery` no longer read a flag's value as the input
file when the flag comes first (`convert --out new.ifc m.ifc` read `new.ifc`).
