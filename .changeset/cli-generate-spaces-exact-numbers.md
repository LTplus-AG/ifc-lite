---
"@ifc-lite/cli": patch
---

`ifc-lite generate-spaces` refuses a `--snap`, `--height`, `--min-area` or
`--top-height` value that is not exactly a decimal number. `--snap ""` used to
mean a snap of 0 and was accepted.
