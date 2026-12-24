---
"@ifc-lite/parser": minor
"@ifc-lite/rules": patch
"@ifc-lite/lists": patch
"@ifc-lite/create": patch
"@ifc-lite/cli": patch
"@ifc-lite/sdk": patch
"@ifc-lite/mcp": patch
"@ifc-lite/viewer": patch
---

A project unit that the file declares but that cannot be read is no longer taken for metres, square metres, cubic metres or kilograms. Lists show such a number as `3000 ?` and leave it out of sums, with a notice. A condition or a rule with a bound in SI on such a value stops with a message that names it, instead of passing or failing on the bare number. Comparing two models reports the same number in a known and in an unknown unit as a change, and shows the unit. Material volumes, zone volumes, densities and the totals of `stats` leave such values out and say so. Base quantities of drawn walls, slabs and beams are not written in a unit that is not known. The parser adds `projectUnitSiScale`, `scaledQuantityValue` and `ProjectUnits.isOmitted`, and `quantitySiScale` answers `NaN` in this case.
