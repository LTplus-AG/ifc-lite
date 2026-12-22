---
"@ifc-lite/wasm": patch
"@ifc-lite/viewer": patch
---

An apostrophe that is not doubled, as in `'Bob's.ifc'`, no longer hides records from the scan for very large IFC files. In the file header it made the scan miss every entity, and the viewer could not open the file. In the data it merged entities up to the next such apostrophe with nothing reported.

Now a header with line breaks loses nothing to one. In the data the entity that holds it is left out and counted in `truncatedRecordCount`. If the apostrophe stands right before the closing quote (`'Smiths''`), every entity up to and including the next one with a string is left out too, for a count of one: the count is of refusals, not of lost entities. The viewer reads the entities behind a damaged one, and scans files again whose saved index may lack entities.
