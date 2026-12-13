---
"@ifc-lite/ids-authoring": minor
"@ifc-lite/viewer": minor
"@ifc-lite/ids": minor
---

IDS Studio opens IDS-Light files (`.yaml`, `.yml`, `.json`) as a new document, listing what the import changed or left out as notes. `importIdsLight` does the same in code. A partOf facet can now name no relation (any relation counts), and the Studio relation picker offers it. An IDS date must now be a real day with a four-digit year (`2025-02-31` is refused); `@ifc-lite/ids` exports the `isValidXsdDateTimeLiteral` check.
