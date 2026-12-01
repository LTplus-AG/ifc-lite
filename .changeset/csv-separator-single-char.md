---
"@ifc-lite/export": minor
"@ifc-lite/sdk": patch
"@ifc-lite/cli": patch
---

`ifc-lite export --format csv --separator '\t'` now writes a tab-separated file.
The shell hands `\t` over as backslash and `t`, which became the file's
two-character "delimiter", so a TSV reader saw one column per row. A separator
that is not one character, or is a quote or a line break, is now refused with a
clear error (the CLI, `bim.export.csv()` and the MCP `export_csv` tool) instead
of writing a file no CSV parser can split. `@ifc-lite/export` exports
`resolveCsvDelimiter` for this.
