---
"@ifc-lite/export": patch
---

Write an attribute set by name to the attribute of that name in the schema of the file.

In an IFC2X3 file, `setAttribute` on a record created in the session could overwrite another attribute, as the place was looked up in IFC4. IFC2X3 orders 19 classes differently, among them `IfcTask`, `IfcApproval`, `IfcCostSchedule` and `IfcPixelTexture`: setting `Status` of a created `IfcTask` changed its `WorkMethod`. In IFC4X3, `IfcGridPlacement` had the same problem.

Also fixed:

- Attributes that only IFC2X3 or IFC4X3 has under that name (`TaskId` of `IfcTask`, `PredefinedType` of `IfcAnnotation`) are now written in a created record too. The edit used to be dropped without a message.
- Text, enumerations, numbers and references are written in the form the schema of the file asks for. In IFC2X3, a reference to a date, such as `CreationDate` of `IfcWorkSchedule`, was written as text.
- A created record that is filled up to its full length gets the number of attributes its class has in that schema: 8 for an IFC2X3 `IfcBeam`, not 9.
- `Coordinates` of `IfcTriangulatedFaceSet` and `IfcPolygonalFaceSet` can be set to another point list by name. The edit used to be refused as "not a number".
- If the class has no attribute of that name in the schema of the file, `stats.warnings` now says so, and `effectiveSourceRecord` and `effectiveCreatedRecord` list the edit in `notWritten`.
