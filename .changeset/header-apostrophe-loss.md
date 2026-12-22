---
"@ifc-lite/parser": patch
---

An apostrophe that is not doubled in the header of an IFC file, as in `FILE_NAME('Bob's.ifc',...)`, no longer makes the TypeScript scans lose entities. Some of these losses were not reported. A header string that never closes now ends where the data starts. Files with a parenthesis in such a string are no longer rejected as truncated.
