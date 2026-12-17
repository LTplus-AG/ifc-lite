---
"@ifc-lite/viewer": patch
---

Error tracking no longer records three more chunk-load failures from a loopback host (localhost, 127.0.0.1, ::1): a Vite CSS preload failure whose URL is loopback, a webpack `ChunkLoadError` whose chunk URL is loopback, and Safari's `Importing a module script failed.` when the page itself is on loopback. The same failures from a deployed URL are still reported.
