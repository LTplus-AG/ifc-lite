---
"@ifc-lite/clash": patch
---

The clash run document version 2 JSON Schema (`getClashRunDocumentV2JsonSchema`)
now compiles under ajv's strict mode, including `strictRequired`, so a host can
compile both public schemas with `strict: true`. What the schema accepts is
unchanged.
