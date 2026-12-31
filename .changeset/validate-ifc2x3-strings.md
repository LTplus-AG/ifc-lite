---
"@ifc-lite/validate": minor
"@ifc-lite/cli": minor
---

`validate --verified` reports each malformed STEP string in the DATA section, such as `'a\b'`, as a finding with the rule `string-syntax`, its record, its bytes and its text. The file gives exit code `1`. This covers IFC2X3 and any file that is checked against an EXPRESS schema passed by the caller, where such a string gave `0` before. Without `ifc-certify`, or without the schema for IFC2X3, the strings are listed as an open check.
