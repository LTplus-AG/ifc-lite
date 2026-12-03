---
"@ifc-lite/export": patch
---

Convert an IFC4 or IFC4X3 model with an IfcProjectedCRS and an IfcMapConversion to IFC2X3 instead of refusing the file: the two records are written as the buildingSMART ePSet_ProjectedCRS and ePSet_MapConversion property sets on the IfcProject (ePSet_MapConversionScaled for an IfcMapConversionScaled), which the georeference reader reads back as the same placement, and the export warnings name them. A file with more than one CRS or conversion, a record something else names, or a map unit that is not a length unit still refuses as before. The merged export is unchanged.
