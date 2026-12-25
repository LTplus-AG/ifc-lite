---
"@ifc-lite/export": minor
"@ifc-lite/data": minor
"@ifc-lite/parser": patch
"@ifc-lite/cli": patch
"@ifc-lite/viewer": patch
---

An IFCX export writes measures in properties in SI units with their type and unit, as it does for quantities. Before, a length property of 3000 in a millimetre file stayed 3000 without a unit, and readers of IFCX take lengths as metres. Lists and ranges are converted number by number, and a range of lengths in metres is written under an official name such as `Height` too. Temperatures become kelvin, and a count keeps its fraction. In a file with several projects the properties of an element are converted with the units of its own project; its quantities still use those of the first project. Units changed in the session count. A value whose unit was named in an edit keeps that unit, and values of an IFCX source keep their type and unit.

`Ifc5ExportResult.stats.propertiesLeftOut` lists each property left out because of its unit or value and why: a measure whose unit is not known, a table, a range or group that would lose a bound or a unit, or a value under an official name that stands for something else, such as a plain number called `Height`. That includes a number without a type or unit that is added to an IFCX model under an official name; such values already in the file stay as they are. The viewer's export messages, the agent operation `exports.changedModels` and `ifc-lite convert` name them. A property read from an IFCX file in the SI unit of its measure now has the size of that unit (`unitSiScale`).

A `changesOnly` export removes the old value of an edited property from its source if the new one is not in the file under the same key.

The parser reads the unit of an enumerated value from its `IfcPropertyEnumeration`. Before, the value counted as one in the unit of the project. `readCurrentProjectUnits` can be asked for the currency alone (`MONETARYUNIT`), so that a unit of another kind that cannot be read does not hide it.
