---
"@ifc-lite/viewer": patch
---

A warm-reopen cache entry that fails to decode no longer forces a reparse when another entry for the same file can serve. The lookup still chooses before any decode, so with the compact code loaded it serves the compact entry (`-cg`). If that entry's payload is corrupt, the loader deletes it as before and then looks up again, serving the f32 entry beside it. Only when no servable entry is left does the load parse. Each entry is tried at most once.
