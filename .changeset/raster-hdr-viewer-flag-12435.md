---
"@ifc-lite/viewer": patch
---

The viewer can build its renderer with the opt-in HDR scene target under `?perf.rasterHdr=1`, so `node scripts/perf/flag-qualify.mjs gpu --flags rasterHdr --out <dir> --models samples,real --real-dir <models>` qualifies it on real models. It stays off by default.
