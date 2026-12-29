---
"@ifc-lite/parser": patch
"@ifc-lite/rules": patch
"@ifc-lite/mcp": patch
"@ifc-lite/sdk": patch
---

Read an element in the units of its own project. In a file with several projects, `resolveOwningIfcProjectId` now also finds the project of an opening, of a door or window in it, and of an object or type that is declared to a project, and answers with the earliest project in the file when several are reached. Rules on properties and quantities compare in the units of the element's project, and the MCP volume and area tools convert each element into the unit they report. A later project that declares no length unit is read in the units of the first one, now also in rules, material volumes, model statistics, `bim.model.units()`, `bim.quantities()` and the unit conversion of the CSV export; one whose length unit cannot be read stays unknown. The new `ProjectUnits.withFileUnits` holds that rule. A file with one project is read as before.
