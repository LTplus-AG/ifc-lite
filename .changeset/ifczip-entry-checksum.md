---
"@ifc-lite/parser": patch
---

A damaged `.ifczip` no longer opens as a model with altered content. Each entry is now checked against its CRC-32: a damaged model is refused with a message that says so, and a damaged image is left out like other unreadable images.
