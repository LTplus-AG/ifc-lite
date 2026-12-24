---
"@ifc-lite/ifcx": minor
"@ifc-lite/export": minor
"@ifc-lite/data": minor
"@ifc-lite/parser": minor
"@ifc-lite/cache": patch
"@ifc-lite/collab": patch
"@ifc-lite/create": patch
"@ifc-lite/query": patch
"@ifc-lite/lists": patch
"@ifc-lite/cli": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
"@ifc-lite/viewer": patch
---

Keep every digit of an integer property beyond 2^53 in IFCX files.

`1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The Rust exporter's JSON, JSON-LD and IFCX files keep the digits too, also in bounded and list values, and so do rooms seeded from an IFC file.

`PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. For arithmetic, `roundedPropertyValue` gives such a value as the nearest number; lists use it, so sums, sorting and number columns still count these integers. Filters compare such a value exactly: `'9007199254740993'` is greater than `9007199254740992`, not equal to it. To name an integer beyond 2^53 in a filter, give its digits as a string. `comparePropertyValues` takes the property's type as an optional fourth argument for this; without it, digits are text.

Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.

Lists and charts in the viewer count an integer beyond 2^53 as a rounded number and show it rounded. The property panel shows every digit for IFCX files and models from the server; for a STEP file it shows the rounded number, as before. The IFCX and STEP exports write every digit.
