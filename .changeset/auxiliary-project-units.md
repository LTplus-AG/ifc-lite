---
"@ifc-lite/export": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer-core": patch
"@ifc-lite/sdk": patch
---

Read each project of a merged IFC file in its own length and angle units in more places. An edited element that is meshed again now carries the project it belongs to, `ifc-lite diff --geometry` and the `ifc-lite view` page mesh each project in its own units when the engine reports them, and unsaved changes to openings, fillings and project declarations count when the owning project of an element is looked up. Files with one project are read as before.
