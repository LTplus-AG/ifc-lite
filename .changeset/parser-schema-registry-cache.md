---
'@ifc-lite/codegen': patch
'@ifc-lite/parser': patch
---

Avoid re-enumerating bundled schema registry keys on repeated metadata and entity-name lookups by tracking writes on decoded bundled entity maps while keeping registries fully mutable, and cache live per-schema name views across overlay revisions (#15344).
