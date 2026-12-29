---
"@ifc-lite/lists": patch
---

Speed up list execution on large models by caching per-entity property and quantity reads across legacy conditions, reusing row set buffers and precompiled matchers during column extraction, skipping unused leaf group row buffers, and avoiding redundant function bindings.
