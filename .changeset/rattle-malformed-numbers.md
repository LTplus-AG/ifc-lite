---
"@ifc-lite/validate": patch
---

Report the check as not evaluated when a file holds a number that ISO 10303-21 does not allow, such as `5e-05`, `.5` or `1.e2`. The verified programs accept these, so such a file could pass. The reason names the record, the bytes and what is wrong with the number.
