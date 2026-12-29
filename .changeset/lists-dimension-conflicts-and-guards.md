---
"@ifc-lite/lists": patch
---

Detect incompatible physical dimensions across quantity and measure property columns within and across federated models, suppressing unit labels and schedule totals for mixed-dimension columns. Refuse public `executeList` runs when `unreadableConditions` are present, and deduplicate per-model entity IDs in first-seen order before row extraction and aggregation.
