---
"@ifc-lite/cli": patch
---

`ifc-lite create` refuses a numeric flag that is not exactly a decimal number
(`--height 3,5`, `--elevation 12abc`, an empty `--position` component, a
`--wall-id` that is not a whole number) instead of writing the value its
leading digits happen to spell into the IFC file.
