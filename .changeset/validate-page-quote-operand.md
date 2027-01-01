---
"@ifc-lite/validate": patch
---

Validation now reads a string in which the `\S\` directive is followed by an apostrophe, such as `'\S\''` for "§". Before, the string ended too early: a file that is correct by our reading of the standard, with such a string in its header, was refused because its schema looked missing, and records after such a string were skipped.
