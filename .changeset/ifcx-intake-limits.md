---
"@ifc-lite/ifcx": major
"@ifc-lite/export": major
"@ifc-lite/cli": minor
"@ifc-lite/viewer": patch
---

IFCX files with ifcx-param data are checked against the limits of ifcx-param before they are parsed, and so is every file that is composed with one. Raw bytes must be valid UTF-8 without a leading byte order mark. The limits include 500 MB, 1,000,000 entries, 10,000,000 attributes, 64 levels of nesting, 1,000,000 points in one mesh and 50,000,000 in all, 4 MiB in one embedded document and 64 MiB in all, and no two members of the same name in one object. A file that breaks a rule is refused with an `IfcxIntakeError`, whose `code` and `reason` say which, and the viewer shows the reason. Files without such data are read as before, unless they are composed with one that has it. In the CLI, a ref is not moved to layers that break these limits together. `readIfcxStack` applies the rules to files that are parsed in another way.
