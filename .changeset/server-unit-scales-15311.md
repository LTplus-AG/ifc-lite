---
"@ifc-lite/server-bin": minor
"@ifc-lite/server-client": minor
---

The server now sends declared area, volume, time and mass unit scales, and each quantity or numeric property carries its unit scale, status and symbol. An undeclared unit is reported as undeclared rather than as the SI default. Cache keys for JSON, Parquet metadata and the data model move one version; geometry keys stay.
