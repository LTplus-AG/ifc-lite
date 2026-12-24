---
"@ifc-lite/wasm": patch
---

`exportStep` with edits puts an attribute set by name on a record created in the session in the right place in an IFC2X3 file.

IFC2X3 orders the attributes of some classes differently from IFC4. Before, setting `Status` of a created `IfcTask` wrote the value into `WorkMethod`. A name the class does not have in the IFC version of the file is no longer written into another attribute, or dropped without a message: the warnings name it.
