---
"@ifc-lite/parser": patch
---

Make the parser worker about 330 KB smaller. Reading an attribute that was edited by name now takes its number type from the schema registry the worker already carries, instead of a second attribute table. The values read stay the same.
