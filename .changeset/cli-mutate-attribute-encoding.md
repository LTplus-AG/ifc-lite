---
"@ifc-lite/cli": patch
---

`mutate --set Name=Zürich` (and `Description` / `ObjectType`) no longer writes the
raw UTF-8 bytes of a non-ASCII value into the STEP file. A reader that takes the
file as ASCII, as ISO 10303-21 says it is, saw two stray Latin-1 characters in
place of `ü`. The value now goes through the same string encoder the property
path uses: non-ASCII text is written as `\X2\` / `\X4\` directives, control
characters and newlines as directives rather than raw, and `\` and `'` are
still doubled.
