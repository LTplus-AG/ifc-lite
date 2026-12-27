---
"@ifc-lite/export": patch
"@ifc-lite/rules": patch
---

IFC5 export and live filters now use the model's attribute order for text
edits. Names and descriptions keep literal punctuation, and clearing an
attribute removes its previous value from filter results.
