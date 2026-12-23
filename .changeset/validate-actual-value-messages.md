---
"@ifc-lite/validate": patch
---

Clearer validation messages that show the actual value. A `GlobalId` finding now says how many characters the value has, or which character is not allowed. A derived attribute's finding shows what the record holds in place of `*`. Findings for abstract entity types and unset mandatory attributes name the type or attribute and what is expected. Rule ids are unchanged.
