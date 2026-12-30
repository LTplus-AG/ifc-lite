---
"@ifc-lite/cli": patch
---

Read property and quantity sort keys once per row when running `ifc-lite query --sort`, avoiding repeated model lookups while comparing rows.
