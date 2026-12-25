---
"@ifc-lite/server-bin": patch
"@ifc-lite/wasm": patch
---

The Rust data model, which the server and the cache use, now says which records it left out because they have a syntax error. They join the one warning that names refused records, with their number and the reason. Records that are referenced but not in the file are counted in the same warning. Two refused records with the same number now count as two there, as in the TypeScript parser. The data itself does not change.
