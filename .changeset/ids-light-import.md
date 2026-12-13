---
"@ifc-lite/ids-authoring": minor
"@ifc-lite/viewer": minor
"@ifc-lite/ids": minor
---

IDS Studio opens IDS-Light files (`.yaml`, `.yml`, `.json`) as a new document, listing what the import changed or left out as notes. `importIdsLight` does the same in code. Each imported specification records its source file in the sidecar's provenance, so an `.idsz` bundle keeps it; new sidecar ops `meta.provenance.add` and `meta.provenance.remove` write it and undo exactly. A partOf facet can now name no relation (any relation counts), and the Studio relation picker offers it. An import over 1 MB, 2,000 facets or 20,000 values is refused, and so is IDS-Light whose aliases expand past 50,000 rules, facets and values; a requirement the IDS audit refuses for its cardinality is left out with a note, and a value whose literal its XSD base does not hold (`0000-01-01` under `xs:date`) is dropped with a note. The gate checks date, dateTime and time literals on the calendar. An IDS date must now be a real day; its year may be signed or longer than four digits (`-0001`, `10000`) but not zero (`2025-02-31` and `0000-01-01` are refused, as libxml2 refuses them). `writeIdsXml` refuses a lone surrogate, which has no UTF-8 form. `@ifc-lite/ids` exports `isValidXsdDateTimeLiteral`, `auditRequirementCardinality` and `notXmlChar`.
