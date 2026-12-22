---
"@ifc-lite/wasm": patch
"@ifc-lite/export": patch
---

Schema conversion now treats STEP comments as whitespace in more readers. A comment before a record's `=` no longer stops enum reconciliation or the IFC2X3/IFC4 required-slot fill and count from finding the record. A comment around an enum member no longer lets a member the target lacks pass through. The IFC2X3 one-product-per-placement pass and the IFC4X3 grid frame read commented references, lists, numbers and `SameSense`. An edit that names the axes of an intersection that had none now gives it its owning grid. The IFC2X3 georeference downgrade now reads a commented `ConversionFactor` value instead of refusing the file, including when the value spans a line break. The TypeScript required-slot count now reads `$` with the shared linear trivia reader: a literal between comments is no longer taken for `$`, and long runs of comments no longer backtrack exponentially. Both writers agree that `#/*c*/5` is no reference and that a list holding only comments is empty. No export that used to succeed now throws.
