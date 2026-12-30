---
"@ifc-lite/wasm": patch
---

A STEP export from a change log keeps the measure type and unit of a length edited to a whole number, as the TypeScript export does. A length set to a mass, to a plain number, to text or to a boolean no longer keeps its old length unit. Text, booleans and logical values take over no unit from the file, also not from a property that was empty. A property that is cleared stays in its unit.
