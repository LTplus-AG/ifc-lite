---
"@ifc-lite/mutations": minor
---

Keep a length and its unit when editing 42 mm to the whole number 45. Changing the measure to mass or the value to text or a boolean drops the inherited unit without converting the value. Text, booleans and logical values take over no unit from the file, also not from a property that was empty or held text before. Renamed properties record this in the optional `unitDropped` journal field. A property that is cleared stays in its unit.

Older change files that kept inherited millimetres on a renamed length changed to text or mass now import without those millimetres. Reopening an older saved session and redoing a length-to-mass edit also omit the old unit, scale and offset when the file member and journal prove inheritance. Explicitly named units and ambiguous histories remain unchanged.
