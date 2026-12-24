---
"@ifc-lite/wasm": patch
---

Native georeferencing now reads ePSet placement numbers that a file stores as text, such as `Eastings` as `IFCLABEL('160073.5')`, the way `@ifc-lite/parser` already does. They used to read as zero, which moved the model to the CRS origin or dropped its georeferencing. Text that starts like a number but is not one, such as `1.52.3`, refuses the placement in both readers.
