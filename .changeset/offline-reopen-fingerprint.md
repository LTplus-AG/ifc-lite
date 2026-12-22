---
"@ifc-lite/cache": patch
---

`computeSourceFingerprintFromBlob` reads its sample windows concurrently. The fingerprint is unchanged.
