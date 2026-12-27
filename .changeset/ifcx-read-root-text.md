---
"@ifc-lite/ifcx": patch
"@ifc-lite/rules": patch
---

Preserve the difference between a missing `Name` and an explicitly empty name
when reopening IFCX. Attribute filters now read the same name as the dedicated
name filter, including readable containment labels, and can match nonempty
`Description` values.
