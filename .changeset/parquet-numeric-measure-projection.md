---
"@ifc-lite/cache": patch
"@ifc-lite/data": patch
"@ifc-lite/export": patch
---

Keep exact IfcNumericMeasure digits alongside finite rounded values in Parquet and BOS, including after edits. Preserve bounded display text through property tables and cache reads. Bounded displays and numbers outside the finite double range leave ValueReal null.
