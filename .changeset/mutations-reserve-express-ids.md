---
"@ifc-lite/mutations": minor
"@ifc-lite/create": patch
---

`reserveExpressIds(store, highest)` keeps ids up to `highest` out of those given to new entities, for a store whose earlier versions used ids it no longer has. `configureExpressIdAllocator` takes a third argument, `limit`, whose `mayGive` says whether an id is the model's to give and whose `onDraftRefused` reports an edit refused in a draft. `runAtomic` and `prepareAtomic` take a second argument, `'edit'` or `'trial'`, which says whether a draft is a real edit: a trial, such as a preview, is refused the same and reports nothing (the default of `prepareAtomic`). With such a limit, creating an entity past the last one throws the new `ExpressIdsExhaustedError` and changes nothing.
