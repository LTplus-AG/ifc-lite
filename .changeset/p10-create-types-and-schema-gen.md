---
'@ifc-lite/create': patch
'@ifc-lite/data': patch
---

Split `@ifc-lite/create` geometry and element type definitions and extract the `@ifc-lite/data` upstream properties parser from `generate-ifc-schema.ts` into bounded sibling modules under 400 lines.
