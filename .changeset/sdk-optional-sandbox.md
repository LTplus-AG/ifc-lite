---
"@ifc-lite/sdk": patch
---

Browser pages that import `@ifc-lite/sdk` (including `@ifc-lite/sdk/headless`) without `@ifc-lite/sandbox` installed now start cleanly in Vite 7 and Vite 8 (dev and production builds), and calling `bim.sandbox` without it fails with a clear message naming `@ifc-lite/sandbox`. When `@ifc-lite/sandbox` is installed, `bim.sandbox` continues to work in Node and in pages built with Vite.
