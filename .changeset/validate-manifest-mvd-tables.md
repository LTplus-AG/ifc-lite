---
"@ifc-lite/validate": patch
"@ifc-lite/cli": patch
---

`validate --verified --rattle-verify-sums` accepts the `SHA256SUMS` of rattle-ifc v0.2.0. It refused the file because of the model view tables in the `mvd/` folder of that release.
