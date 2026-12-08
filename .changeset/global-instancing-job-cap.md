---
"@ifc-lite/wasm": minor
"@ifc-lite/geometry": minor
---

Global instance plan (`?perf.globalInstancing=1`, off by default): the streaming pre-pass plans content keys only for models with at most 200,000 occurrence jobs. Key hashing runs serially on the pre-pass worker and each plan stage dispatches only once hashed, so a very large model of small elements streamed at hashing speed instead of meshing speed. Past the cap the pre-pass emits its jobs exactly as with key planning off (no `global-key-plan` events, no `planIndex`), and its `prepass-columns` event carries the new optional `globalPlanSkipped: 'job-cap'` field. The geometry pool then leaves the plan unarmed (mapped-item counts included), reports it as not applied, records a `prepass.keyPlanSkipped` trace milestone, and adds the reason as `globalPlanSkipped` to its `complete` event.
