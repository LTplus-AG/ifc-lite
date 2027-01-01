---
"@ifc-lite/parser": minor
"@ifc-lite/cli": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

The model comparison no longer reads small values as 0. An expansion coefficient of 1.2e-5 and one of 2.4e-5 counted as the same, and so did two very small areas. Small values below 0.1 (in SI units) are now compared with 4 significant digits, so more small differences can appear. A length below 1e-6 m still counts as 0, and so do an area, volume, angle or temperature below 1e-9 in SI and a number without a unit below 1e-15, because such a value can come out of computing. Any other value is 0 only when it is exactly 0. From 0.1 upwards values are compared with 4 decimals as before; only a value exactly halfway between two of them can now be rounded the other way.

The viewer's details of a change compare the same values: there, two small values that differ get a row, and the two sides of a row never read the same. An attribute with a number, such as the height of a door, no longer gets a row that reads `-0 -> 0` when it only differs from 0 by noise.

`roundToScale` takes the unit type as an optional second argument. Fingerprints that were stored outside ifc-lite have to be built again before they are compared with new ones.
