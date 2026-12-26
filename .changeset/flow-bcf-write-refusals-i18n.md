---
"@ifc-lite/flow-nodes": patch
"@ifc-lite/viewer": patch
---

Preserve redacted structured refusals across `sendBcfWrite` and multi-row `bcf.createTopic` failures, scrub colliding journal metadata on settlement fallback, summarize remote BCF failures safely by status and host, and localize Flow BCF write refusals and outbox failure causes across all five viewer languages (#14777, #15359).
