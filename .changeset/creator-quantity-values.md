---
"@ifc-lite/create": major
"@ifc-lite/cli": minor
---

Write element quantities whole or not at all, and refuse numbers that cannot be written as declared, when creating IFC files.

A quantity that `addIfcElementQuantity` refuses no longer leaves the quantities before it in the file. Small lengths, areas, volumes, weights and times (below 0.000001) keep their value: `1e-11` was written as `0.0` and is now `1.E-11`.

Breaking are these refusals, which now throw:

- A quantity count that is not a finite number, like the other quantities. `NaN` was written as `NaN`, which is not valid IFC, `null` was written as `0`, and a count given as text (`"5"`) was accepted.
- A quantity count from 1e21, which cannot be written as a whole number here.
- A number with a fraction under an integer type in a property set: `2.5` as `IfcInteger` was written as `IFCINTEGER(3)`. A whole number such as `2.0` is still written, and `IfcCountMeasure` and `IfcNumericMeasure` keep their fraction.

`ifc-lite create` with such a value in `--qset` or `--pset` then ends with exit code 1 and writes no file.
