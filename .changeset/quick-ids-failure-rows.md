---
"@ifc-lite/viewer": patch
---

Opening a requirement with thousands of failing elements in the validation results builds only the rows in view, not one row per element. When more than 50 failing elements, or more than 50 members of a set check, are listed, the list scrolls in its own box, as the list by element does, and tells screen readers each row's position. Shorter lists look the same as before.

In all long result lists (validation, clash, BCF topics, compare), the row with the keyboard focus keeps it when you scroll away, and Tab and Shift+Tab go on from there.
