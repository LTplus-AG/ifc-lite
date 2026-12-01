---
"@ifc-lite/cli": patch
---

`props --id`, `mutate --id` and `anonymize --id` now accept only an express ID (`42` or `#42`). They used to read the leading digits of anything, so a GlobalId such as `3WWq...` or a typo such as `42x` printed, rewrote or exported a different, real entity (#3, #42) and exited 0. A value that is not an express ID is now refused.
