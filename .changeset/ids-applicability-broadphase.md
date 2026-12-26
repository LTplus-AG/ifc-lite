---
"@ifc-lite/ids": minor
---

Speed up IDS validation when a specification selects elements only by partOf, classification, material, or property without an entity type. Previously, validation scanned every entity in the model for each such specification; it now narrows candidates from the model's existing relationship and property indexes while preserving identical results and report order. `IFCDataAccessor` has four new optional methods for this: `getEntitiesWithProperties`, `getEntitiesWithClassifications`, `getEntitiesWithMaterials` and `getEntitiesWithPartOf`.
