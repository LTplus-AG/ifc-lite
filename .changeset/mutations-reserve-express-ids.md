---
"@ifc-lite/mutations": minor
---

`reserveExpressIds(store, highest)` keeps ids up to `highest` out of those given to new entities, for a store whose earlier versions used ids it no longer has. `configureExpressIdAllocator` takes a third argument, `mayGive`, which says whether an id is the model's to give; creating an entity past the last one throws the new `ExpressIdsExhaustedError` and changes nothing.
