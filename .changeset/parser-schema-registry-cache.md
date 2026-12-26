---
'@ifc-lite/codegen': patch
'@ifc-lite/parser': minor
---

Avoid re-enumerating bundled schema registry keys on repeated metadata and entity-name lookups by tracking writes on decoded bundled entity maps while keeping registries fully mutable, and cache live per-schema name views across overlay revisions (#15344). Because decoded bundled `entities` maps are write-tracked proxies, passing one directly to `structuredClone` or `postMessage` throws `DataCloneError`; clone a plain copy (`{ ...registry, entities: { ...registry.entities } }`) instead.
