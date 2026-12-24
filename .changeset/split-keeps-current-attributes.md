---
"@ifc-lite/create": patch
"@ifc-lite/ids": patch
"@ifc-lite/ifcx": patch
---

The new piece of a split element carries the current name, including one changed in the session, and now also the description, object type and tag (the long name for a space). Previously it got the name from the file and none of the others.

Newly created walls, slabs, beams, columns, members, plates, roofs, doors, windows, openings and spaces, split pieces included, now keep a name, description, object type, tag or long name such as `#12`, `.A.`, `*` or `$`. Previously such a text was saved as a reference, an enumeration, a derived value or nothing. A name in apostrophes, such as `'A'`, now also keeps them when the session is exported to IFC5 or Parquet.
