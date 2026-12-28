---
"@ifc-lite/cli": minor
---

Add `ifc-lite param batch`, which writes the rows of a data package for a parametric definition (ifcx-param) as products in an IFCX file: for each row a type and one placed object with its geometry, side by side. The definition and the package are in the file, so it needs nothing from outside. A row that does not evaluate is refused and reported, never written in part. A catalogue that does not fit into one file goes on in a next one. Definitions of ifcx-param 1.0 without nested products, slots, supplied meshes, lookup packages, a context or inputs that each occurrence sets are supported.
