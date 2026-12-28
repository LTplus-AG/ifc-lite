---
"@ifc-lite/export": patch
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
---

IFC5 export and live filters now use the model's attribute order for text
edits, drop absent fields after entity retypes, and trim padded enumeration
tokens to match STEP serialization. Names and descriptions keep literal
punctuation, and clearing an attribute removes its previous value from filter
results.
