---
"@ifc-lite/wasm": minor
---

Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass reads each job's content key from the raw STEP records of the product, its shape and its representations instead of decoding them, and falls back to the decoded path for any record the strict readers do not settle, so the keys and the plan are unchanged. This cuts key hashing by about 5–10x (native, 1M jobs: 4.7–5.0 µs to 0.5–0.7 µs per job on small repeated elements), below the cost of the routing key the pre-pass already computes with the plan off. The job cap rises accordingly from 200,000 to 2,000,000 occurrence jobs, so models up to the measured 1M tier keep the plan's GPU memory and frame-time wins.
