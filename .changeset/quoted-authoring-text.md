---
"@ifc-lite/create": major
"@ifc-lite/viewer": patch
---

Creating or copying IFC records now preserves names, descriptions, tags and other text that looks like STEP syntax. A name that looks like an entity reference stays text even when a copy gets its own geometry.

Breaking change for scripts using `editStructuralEntityInStore` in `@ifc-lite/create`. Use `null` instead of `"$"` to clear an optional text field. For example, `{ Description: null }` clears the description and `{ Description: "$" }` stores a literal dollar sign. Builders and structural text edits also preserve reference-like strings, `.A.` and `*` as text. Named edits and raw positional tokens are unchanged.
