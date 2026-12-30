---
"@ifc-lite/export": major
"@ifc-lite/mutations": patch
"@ifc-lite/parser": patch
"@ifc-lite/wasm": patch
---

Breaking change for STEP export. When a renamed scalar property came from a detached set and its recorded source cannot be verified, `StepExporter` now throws `Cannot recover source record for "<set>.<prop>"` instead of writing a file with a potentially incorrect value. Replay the journal against its original model or correct the missing source record before retrying.

The parser and mutation fixes restore the existing rule that a deletion applies only to the original attachment. A property set attached to an element or a type after a set of the same name was deleted there now shows in the edit view, with all its properties. Before, the deletion hid it, so its properties could not be edited or deleted. Editing, adding, renaming or deleting a property of that name now reaches the attached set, is recorded, and can be undone and redone. The set deleted before stays deleted. Sessions saved earlier show the attached set as well.

STEP export writes the same: an edit joins the attached set instead of leaving a second set of that name beside it. Where several sets of the name were attached again, a new property joins the first. The TypeScript and Rust writers agree on these cases. The Rust writer preserves each same-named set’s description when it can match the set to its source by name and `GlobalId`. Malformed IDs or duplicate saved IDs can prevent a match. Without a match, the writer uses a shared description if the eligible sources agree and writes `$` otherwise.
