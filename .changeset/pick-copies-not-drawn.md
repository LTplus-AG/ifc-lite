---
"@ifc-lite/renderer": patch
---

Moving the mouse over a small model no longer makes its see-through parts look stronger. The copies made to find the element under the mouse were drawn on top of the elements themselves, in glass and in everything faded by "Fade the rest (X-Ray)", which also cost many extra draw calls per frame (#14925).
