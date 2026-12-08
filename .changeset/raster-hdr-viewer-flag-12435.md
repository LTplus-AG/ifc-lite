---
"@ifc-lite/viewer": patch
---

The viewer can build its renderer with the opt-in HDR scene target under `?perf.rasterHdr=1`, so `scripts/perf/flag-qualify.mjs --flags rasterHdr` qualifies it on real models. It stays off by default.
