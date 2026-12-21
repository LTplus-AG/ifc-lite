---
"@ifc-lite/server-bin": patch
---

On a malformed file that reuses an `IfcSpace` or `IfcZone` express id for another product, the `properties` map now lands only on the space or zone mesh. Before, the other product with the same id received the space's properties too (#14048).
