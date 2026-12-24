---
"@ifc-lite/viewer": patch
---

An IFCX export that leaves something of the elements out now says what, instead of reporting plain success. The export dialog and "Export modified IFC" give the number and up to five names: openings, whose holes the shapes already have; type objects that were changed, because the file holds only elements; elements whose parametric data is not carried over; and, in a changes-only file, elements whose edited GlobalId is not in it, because the old one matches them to the source.
