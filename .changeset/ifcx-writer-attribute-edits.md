---
"@ifc-lite/ifcx": patch
---

When exporting with a mutation view, `IfcxWriter` now applies edits to
`GlobalId`, `Name` and `Description` on existing and newly created elements.
It uses the model's attribute order so IFC2X3 approvals keep their correct
names and descriptions.
