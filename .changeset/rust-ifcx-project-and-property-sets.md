---
"@ifc-lite/wasm": patch
"@ifc-lite/cli": patch
---

`exportIfcx` and `ifc-lite export --format ifcx` keep the `GlobalId`, `Name` and `Description` of the `IfcProject`. Before, the project got a path made from its STEP record number, so projects from different files could share one, and its name and description were missing.

Property values are no longer lost when several property sets of an element use the same property name. Each differing value is also written under the name of its set, `bsi::ifc::v5a::<Pset>::<Name>`. Before, only the last one was in the file.

With `onlyKnownProperties` set to `false`, every property is written under the name of its set, and `bsi::ifc::prop::<Name>` is used only for official IFC5 names, as `Ifc5Exporter` does. Before, a property called `Name` or `Description` replaced the one of the element.
