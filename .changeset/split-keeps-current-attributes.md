---
"@ifc-lite/create": patch
"@ifc-lite/export": patch
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
"@ifc-lite/parser": minor
---

The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.

Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name that looks like a STEP reference (number sign and 12), an enumeration (`.A.`), a derived marker (`*`), or null (`$`), including in export warnings and tabular/IFCX exports. Previously such a text was saved as a reference, an enumeration, a derived value or nothing.

`@ifc-lite/parser` now exports `SKIP_DISPLAY_ATTRS` so overlay attribute synthesis omits the same non-display slots as loaded entities.
