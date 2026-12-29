---
'@ifc-lite/cli': minor
---

`ifc-lite convert` can write IFCX files with ifcx-param data as IFC4 or IFC4X3 products.

`--ifcx-mode products` writes product types with shared geometry, ports, catalogue data and typed properties as IFC entities, and reports omissions. The default `--ifcx-mode embed` still stores the native IFCX document so converting back restores it.
