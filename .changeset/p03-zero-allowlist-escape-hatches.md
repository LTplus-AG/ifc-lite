---
"@ifc-lite/flood-check": patch
"@ifc-lite/flow-nodes": patch
"@ifc-lite/geo": patch
"@ifc-lite/host-protocol": patch
"@ifc-lite/load-trace": patch
---

Replace avoidable `as unknown as` casts and an unannotated promise swallow with typed guards and explicit decoders. Public signatures are unchanged. Stored BCF publication records now decode to fresh records, and fields that must be strings (`state`, failure `code`, receipt `evidence`, check `result`) are no longer accepted as single-element arrays. `parseTagRules` and `parseCheckJobs` in `@ifc-lite/flow-nodes` now return fresh objects with only their declared fields: undeclared keys on rules, jobs and sources are dropped, including `filename` on an embedded source and `name` on a slot source, which `ResourceSource` does not declare for those kinds. Validation is unchanged, so the same inputs are accepted and refused as before.
