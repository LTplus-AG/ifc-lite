---
"@ifc-lite/cli": patch
---

`layer log` no longer crashes on a layer whose stored provenance manifest has
no author (`TypeError: Cannot read properties of undefined`). Such a layer,
and one with a blank principal, is listed with the author `unknown`.
