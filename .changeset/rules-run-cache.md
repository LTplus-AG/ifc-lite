---
"@ifc-lite/rules": patch
---

Running a rule set now reuses applicability results and parsed element properties, quantities, attributes, materials, and classifications within the same run instead of scanning the model and parsing the same records again for every rule. Models with unsaved edits stay on the uncached path, and results, ordering, warnings, and errors are unchanged.
