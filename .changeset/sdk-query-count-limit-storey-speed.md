---
"@ifc-lite/sdk": minor
---

Counting, paginating, listing products, and grouping by storey in headless queries are substantially faster on large IFC models. Unfiltered queries now skip non-product records, `count()` and `limit()` avoid building entity records outside the requested window, and `storey()` follows containment and decomposition edges directly without scanning unrelated relationships.
