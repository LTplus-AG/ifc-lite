---
"@ifc-lite/ifcx": minor
---

`parseIfcx` and `parseFederatedIfcx` have the new option `retainParametric`. The result then has `parametric`, a `ParametricScene` that gives the parametric occurrences of the file and evaluates one of them with other values. The parsed result stays as it is.
