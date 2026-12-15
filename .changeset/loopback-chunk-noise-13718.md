---
"@ifc-lite/viewer": patch
---

Error tracking no longer records a Chromium or Firefox dynamic import failure whose chunk URL is on a loopback host (localhost, 127.0.0.1, ::1). Those come from a copy of a production build served locally, not from a deployment.
