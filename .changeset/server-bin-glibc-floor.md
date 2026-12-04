---
"@ifc-lite/server-bin": patch
---

The linux-x64 and linux-arm64 server binaries run on glibc 2.35 again, so
Ubuntu 22.04 and Debian 12 (including `node:*-bookworm-slim` images) work. 4.2.0 needed
glibc 2.38 and exited at startup on those systems (#12658).
