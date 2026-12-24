---
"@ifc-lite/export": minor
"@ifc-lite/cli": patch
---

Say which whole numbers a STEP export changed.

A value with a fraction in a property that holds whole numbers only is still written rounded (`2.5` as `IFCINTEGER(3)`), and `stats.warnings` now lists every such value with its element and property. Halves go up: `2.5` becomes `3` and `-2.5` becomes `-2`. A property value that cannot be written as a whole number at all (from 1e21, or text that is no number) is written without a value, as before, and is now listed too.

Values set directly on a record follow the same rule, and the line names the record and the attribute:

- A whole number given with its type (`setPositionalAttribute` or `createEntity` with `{ typed: { type: 'IfcInteger', value: 2.5 } }`) is now rounded to `3`. The fraction used to be cut off to `2` without a message.
- A fraction in an attribute that holds whole numbers only, such as `setAttribute(60, 'CreationDate', '2.5')`, is now rounded. It used to be written as `2.5`, which is not valid there. Lists count too (`RefLatitude` of `IfcSite`, `CoordIndex`). Whole numbers given as text keep all their digits.
- A type given with the value is read in the schema of the file: `IfcCountMeasure` holds whole numbers only in an IFC4X3 file, so `2.5` is written as `3` there. IFC2X3 and IFC4 files keep the fraction.

`stats.changedValues` holds these changes on their own: `entityId` is the element or type for a property, and the record itself for a value set directly on one. `recordId`, `attribute` and `written` say where the value is and what was written. A merged export lists its changes in `stats.warnings` only, has no `changedValues`, names the model, and leaves out values that are not in the merged file. `ifc-lite mutate` prints the export's warnings.

An export through the Rust writer (`exportStep`) does not list these values yet, and still cuts the fraction off a whole number set directly on a record.
