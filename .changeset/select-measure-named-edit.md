---
"@ifc-lite/export": patch
---

STEP export no longer writes a bare number when an attribute whose schema type is a SELECT of measures (such as `IfcFixedReferenceSweptAreaSolid.StartParam` in IFC4X3) is edited by name (#14985). Unambiguous single-measure SELECTs are type-qualified automatically; ambiguous or invalid values leave the slot unchanged and report a warning.
