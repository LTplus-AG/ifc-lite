---
"@ifc-lite/ifcx": major
"@ifc-lite/wasm": major
---

Keep the original file. Before exporting an older pinned `ifcx-param/1.0` occurrence, regenerate its geometry from the pinned definition, data package and original inputs using the matching evaluator (0.6.0 for this release) and the intended project profile. Never paste a digest into an old record.

`readExportScene` and `readEvaluatedExportScene` report an `instanceStatus` fault for a missing or malformed bake profile digest or an invalid project profile. When the file contains the definition, they also check that the digest matches the effective profile and that the outputs include required unconditional clearances. Export adapters must skip faulted elements and all elements they host, directly or indirectly.

When constructing an `IfcxParamSliceResult` with `status: 'ok'` from `@ifc-lite/wasm/ifcx-param`, include the evaluator's `bakeProfileDigest` string. Update adapters and test fixtures that construct these results. Callers that only read existing fields need no changes.
