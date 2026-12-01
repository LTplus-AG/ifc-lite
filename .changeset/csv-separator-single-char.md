---
"@ifc-lite/cli": minor
---

`ifc-lite export --format csv --separator '\t'` now writes a tab-separated file. The shell hands `\t` over as backslash and `t`, which became the file's two-character "delimiter", so a TSV reader saw one column per row. A CSV separator that is not one character, or is a quote or a line break, is now refused with a clear error instead of writing a file no CSV parser can split.
