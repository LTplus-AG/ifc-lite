---
"@ifc-lite/viewer": patch
---

The viewer can build its renderer with the opt-in HDR scene target under `?perf.rasterHdr=1`, so `node scripts/perf/flag-qualify.mjs gpu --flags rasterHdr --out <dir> --models samples,real --real-dir <models>` qualifies it on real models. `real` picks only the campaign models it recognises by filename in `<models>` (see `REAL_MODELS` in `scripts/perf/flag-qualify-lib.mjs`); qualify any other file with a `name=path` model, for example `--models samples,mine=/path/to/my-project.ifc`. It stays off by default.
