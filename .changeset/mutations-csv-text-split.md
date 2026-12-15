---
"@ifc-lite/mutations": patch
---

Move CSV text parsing and header auto-mapping out of `CsvConnector` into their own module. `CsvConnector.parse` and `autoDetectMappings` delegate to it; exports and behaviour are unchanged.
