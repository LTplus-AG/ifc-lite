---
"@ifc-lite/export": patch
---

Convert an IFC4 or IFC4X3 model with an IfcProjectedCRS and an IfcMapConversion to IFC2X3 instead of refusing the file: the two records are written as the buildingSMART ePSet_ProjectedCRS and ePSet_MapConversion property sets on the IfcProject (ePSet_MapConversionScaled for an IfcMapConversionScaled), which the georeference reader reads back as the same placement, and the export warnings name them. A file with more than one CRS or conversion, a record something else names, a conversion whose SourceCRS is not the project's only 3D representation context, an IfcProject that already carries one of those property sets, a map unit that is not a length unit, or a conversion based unit whose name the readers would scale differently from its ConversionFactor still refuses as before. The property sets' GlobalIds derive from the IfcProject's GlobalId. The merged export is unchanged.
