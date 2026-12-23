---
"@ifc-lite/ifcx": minor
"@ifc-lite/export": minor
"@ifc-lite/data": minor
"@ifc-lite/parser": minor
"@ifc-lite/cache": patch
"@ifc-lite/collab": patch
"@ifc-lite/create": patch
"@ifc-lite/cli": patch
"@ifc-lite/wasm": patch
"@ifc-lite/server-bin": patch
---

Keep every digit of an integer property beyond 2^53 in IFCX files.

`1234567890123456789` was written to IFCX as `1234567890123456800`, without a warning. A pset-qualified key now holds the digits as text, so no JSON reader rounds them, and an official flat key holds the exact JSON number. The IFCX reader keeps the digits of both, so IFC to IFCX and back gives the same integer. `stats.roundedIntegers` lists each such integer that a reader with 64-bit floats will round, and each one that was already rounded in the session, and `ifc-lite convert` prints them. The JSON, JSON-LD and IFCX exports of the Rust exporter, bounded and list values read from an IFC file, and rooms seeded from one keep the digits too.

`PropertyTable` and `Property.value` can now return a string for a property of type `Integer`: the digits of an integer beyond 2^53, which a number cannot hold. Smaller integers stay numbers. `comparePropertyValues` compares such a string with a number as numbers.

Integers between 2^31 and 2^53 from an IFCX file no longer wrap around to another number in the property table or the cache.
