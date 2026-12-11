---
"@ifc-lite/wasm": minor
---

Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass reads each job's content key from the raw STEP records of the product, its shape and its representations instead of decoding them, and falls back to the decoded path for any record the strict readers do not settle, so the keys and the plan are unchanged. Key hashing now costs less than the routing key the pre-pass already computes per job with the plan off. The job cap rises accordingly from 200,000 to 2,000,000 occurrence jobs, so models of that size keep the plan's GPU memory and frame-time wins.
