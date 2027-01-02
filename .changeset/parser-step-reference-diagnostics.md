---
"@ifc-lite/parser": patch
---

Report a reference in a single-value property's NominalValue as unreadable when properties are read through the columnar store. Distinguish missing GlobalIds from empty strings in parser warnings for entities whose root metadata is extracted (relationships are not covered), while keeping the entity table unchanged. Follow edits and deletions on nested material properties when reading through a material overlay.
