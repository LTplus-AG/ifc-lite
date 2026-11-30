---
"@ifc-lite/cli": patch
---

Numeric flags are read whole (#12129). `ifc-lite create` and `ifc-lite generate-spaces`
refuse a value that is not exactly a decimal number (`--height 3,5`, `--elevation 12abc`,
`--snap ""`, an empty `--position` component, a `--color` component that is not a number, a `--wall-id` that is not a whole number)
with an error naming the flag (a numeric flag given last with no value is refused too, not defaulted), instead of writing the value its leading digits spell
(or 0) into the IFC file. `ifc-lite analyze --where` compares against the whole
threshold: `>3,5` used to compare against 3; an unreadable threshold now warns and
matches nothing, and a rule colour with an unreadable component falls back to red.
