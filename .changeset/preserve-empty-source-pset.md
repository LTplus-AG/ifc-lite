---
"@ifc-lite/export": patch
"@ifc-lite/mutations": patch
"@ifc-lite/wasm": patch
---

STEP export keeps an empty source property or occurrence quantity set when editing a populated namesake. Filling the only source set reuses its identity when ownership permits. A name-wide property-set deletion removes the empty definitions that owner named when the edit was made. The Rust writer also skips undone journal rows. Editing quantities directly owned by a type through Rust is tracked separately in #15104.

Importing a journal after restoring an entity with its original creation token now keeps the creation in journal order. STEP export uses that order when a relationship is created after a property-set deletion.
