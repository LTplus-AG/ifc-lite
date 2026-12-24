---
"@ifc-lite/wasm": patch
---

The Rust data model, which the server and the cache use, now says which records it left out because they have a syntax error. They join the one warning that names refused records, with their number and the reason. Records that are referenced but not in the file are counted in the same warning. The data itself does not change.
