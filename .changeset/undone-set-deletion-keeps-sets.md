---
"@ifc-lite/export": patch
---

`StepExporter` saves the property and quantity sets that only an undone edit names as the file has them, with their GlobalIds and relations (#15105). Before, deleting a property set and undoing it lost an empty set of the same name and gave the other a new GlobalId.
