---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

Schema conversion now treats STEP comments as whitespace in more readers. A comment before a record's `=` no longer stops enum reconciliation or the IFC2X3/IFC4 required-slot fill and count from finding the record. A comment around an enum member no longer lets a member the target lacks pass through. The IFC2X3 one-product-per-placement pass and the IFC4X3 grid frame read commented references, lists, numbers and `SameSense`. An edit that names the axes of an intersection that had none now gives it its owning grid. The IFC2X3 georeference downgrade now reads a commented `ConversionFactor` value instead of refusing the file. No export that used to succeed now throws.
