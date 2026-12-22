---
"@ifc-lite/parser": patch
---

An apostrophe that is not doubled in the header of an IFC file, as in `FILE_NAME('Bob's.ifc',...)`, no longer makes the TypeScript scans lose entities. Some of these losses were not reported. A header string that never closes now ends where the data starts. Files with a parenthesis in such a string are no longer rejected as truncated.

A header that is written as the standard asks is read as before. When a quote or a parenthesis in it is wrong, `onDiagnostic` and the console now say that the header is damaged and that entities may be missing. This warning can be absent when an entity comes before the end of the header is recognised, or when the header does not end within 1 MiB.
