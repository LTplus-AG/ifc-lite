---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": minor
---

Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass plans content keys only for models with at most 200,000 jobs. Key hashing is serial on the pre-pass worker, and on a 1M-job model of small elements it held back dispatch until the stream completed 2.3x later than off. Past the cap, the pre-pass emits exactly the events of key planning off (no `global-key-plan` events and no `planIndex`), and its `prepass-columns` event carries the new optional `globalPlanSkipped: 'job-cap'` field. The geometry pool then leaves the plan unarmed, reports the plan as not applied, records a `prepass.keyPlanSkipped` trace milestone, and adds the reason as `globalPlanSkipped` to its `complete` event.
