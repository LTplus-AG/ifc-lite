---
"@ifc-lite/validate": patch
"@ifc-lite/cli": patch
---

`validate --verified` no longer stops on a sign error whose EXPRESS rule it did not recognise, such as a negative `IfcColourRgb.Red`. It ended with exit code `2` and lost every other finding of the file. Rules with a range (`IfcNormalisedRatioMeasure`, `IfcDimensionCount`) and the derived scales of `IfcCartesianTransformationOperator` are now named, and the exit code is `1`. An error of the field ledger that has no name yet stays a confirmed error: rule `field-ledger`, with its record and attribute.
