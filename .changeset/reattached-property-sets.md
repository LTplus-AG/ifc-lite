---
"@ifc-lite/export": patch
"@ifc-lite/mutations": patch
"@ifc-lite/wasm": patch
---

STEP exports keep a property set that was deleted by name and explicitly attached again later in the edit history. This works when the type's `HasPropertySets` or an existing relationship is written again, by position or by name, and when a new relationship attaches the set. Other attachments deleted at the same time stay deleted. Properties written under the same name join the restored set. The TypeScript and Rust writers now agree on these cases. In the TypeScript writer, a property that was renamed into another set also keeps its source record there when the set it came from was deleted and attached again. The Rust writer still refuses renames.

A created entity restored from an older payload without a `creationId` now takes its place in the edit history from its only creation record. A payload whose token does not match, whose class differs, or which has several creation records is treated as existing before the history.
