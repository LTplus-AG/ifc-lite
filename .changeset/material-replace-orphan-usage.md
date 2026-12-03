---
"@ifc-lite/create": patch
---

Replacing an element's material (`bim.store.assignMaterial`, the inspector's material picker) no longer leaves the old `IfcMaterialLayerSetUsage` or `IfcMaterialProfileSetUsage` in the model. A usage is the per-occurrence record, and once its association is replaced nothing points at it, so the export failed `ifcopenshell.validate` ("AssociatedTo: SET [1:?] ... ()"). The usage goes with the association it belonged to; a usage another element still uses, and a shared material or layer set, stay.
