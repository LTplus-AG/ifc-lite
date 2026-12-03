---
"@ifc-lite/cli": patch
---

`layer log` no longer crashes on a layer from another tool whose provenance
manifest has no author or a principal that is not a string. Such a layer, and
one with a blank principal, is listed with the author `unknown`; a missing
`created` or `intent` prints as `-`, and a null manifest as `(no manifest)`.
