---
"@ifc-lite/create": patch
"@ifc-lite/viewer": patch
---

Creating or copying IFC records now preserves names, descriptions, tags and other text that looks like STEP syntax. A name that looks like an entity reference stays text even when a copy gets its own geometry.

Scripts using builders or structural text edits now save reference-like strings, `.A.`, `*` and `$` as literal text. Use `null` to clear optional structural fields. Named edits and raw positional tokens are unchanged.
