# Architecture cleanup hillclimb

## Proposed sweep charter

Trace one architectural seam end to end: how viewer ingest turns model-local geometry and entity references into federated viewer state. Begin with STEP, IFCX and LandXML ingest and follow their immediate consumers. Review every row of the two viewer inventories below once. Include a Rust producer only if a traced value crosses that boundary. Record unrelated findings separately and stop at that boundary.

The first candidate is the ownership of ID translation between useIfcLoader, federationOffset and instancedFederationOffset. Their reviewed arithmetic covers five, four and two sites respectively. They operate at different times. Before moving code, demonstrate which sites share input ID space, output ID space and offset ownership. An ordinary mesh and a deferred instance can arrive through different entry points.

## Starting measurements

At revision `74a6d05983`, all four commands passed.

| Command (run with node) | Baseline | What to inspect |
| --- | --- | --- |
| scripts/check-single-load-path.mjs | 15 reviewed parser-calling files among 5,098 viewer files | Trace the publisher for each call. Include CRDT reconstruction in the inventory as a distinct operation. |
| scripts/check-federation-id-math.mjs | 30 reviewed sites in 14 files | Classify each as ingest, deferred drain, reverse lookup or another evidenced operation. |
| scripts/check-module-size.mjs | 242 allowlisted files among 9,268 measured | The recorded useIfcLoader.ts budget is 2,168 lines. Use size to locate mixed responsibilities. |
| scripts/check-refwalk-guards.mjs | 21 candidate walks guarded, eight fan-out reviews | Consult only if a traced Rust producer walks file-supplied references. |

The inputs to the first two rounds are the committed inventories in
`scripts/single-load-path-reviewed-files.txt` and
`scripts/federation-id-math-reviewed-files.txt`. A reviewed exception is a candidate for inspection. Removing an exception by moving its arithmetic behind a new alias earns no credit.

## Rounds and acceptance

1. **Map ownership.** For each inventory row record the caller, source of the ID or snapshot, the conversion or parse, and the consumer that publishes or reads it. Mark each row as canonical, independently required, or duplicating a named owner. Record a call site or test for each decision.
2. **Pick one defect class.** Prioritize an observable mismatch, then duplicated policy with identical preconditions. Record the smallest reachable example and the existing owner that can absorb the work. If the owners have different contracts, document the distinction and retain both.
3. **Prove one change.** Use a ready issue per defect class. Exercise the public load or selection path on one model and on two models with colliding local IDs. For a deferred path, observe the ID after drain. For a reverse lookup, include an overlay ID where applicable. Compare the same fixture before and after, recording model identity, express ID and selected or rendered result. Use a real authoring-tool model for user-visible claims.
4. **Measure and decide.** Record the before/after count of independent implementations of the selected policy, removed reviewed sites and surviving callers. Accept a cleanup when it removes a duplicated decision or fixes the demonstrated mismatch and preserves the other observed behavior. Run the affected gates, root typecheck and tests, and the repository pre-handoff check after committing. Apply the repository performance checks if the change reaches a performance-sensitive producer.

Close the sweep when every starting inventory row has a disposition and every confirmed defect class has a fix or a recorded deferral with a reason. If the trace finds no shared policy or mismatch, the completed ownership map is the result. The proposed charter can serve as the sweep issue body before implementation begins.

## Eight-round execution record

| Round | Evidence inspected | Decision |
| --- | --- | --- |
| 1. File loading | useIfcLoader dispatches STEP to the main thread or worker and IFCX through viewerModelIngest or federatedIfcxComposition. | Retain the three loader-owned parser callers. Composition has multiple source layers. |
| 2. Room reconstruction | collabSlice supplies the parser to owner-seed and room-reconstruct. room-step-source binds portable source rows and share-scope materializes edited STEP. | Retain all five room callers. Their input is room or edited state. |
| 3. Derived parser stores | new-ifc-file validates a scaffold, effective-ifc-store and appearance/query-scope evaluate snapshots, and section-export consumes cropped bytes. The two playground modules own headless inputs and idsValidation owns its worker copy. | Retain all seven callers. None introduces a second viewer file-loading path. |
| 4. ID ownership | globalId owns model lookup, useIfcLoader shifts point-cloud IDs and per-element map keys, federationOffset handles flat meshes, and instancedFederationOffset handles occurrence records at drain. | Retain the four owners. A shard has entityId and itemId, with a different shape and lifetime from MeshData. |
| 5. Known-model readers | buildFingerprints, generate-schedule, saved-analysis-run-binding, loadReport and ifc5-exporter each know which model supplied the ID. | Retain the five readers. Routing these through a viewer-store lookup would add a dependency or change the required input. |
| 6. Other ID spaces | merged-inverse-claims allocates output STEP IDs, model-ifcx-export computes a safe upper bound, and ghost sizes a transient ID band. | Retain these three independent operations. |
| 7. Provisional and committed LandXML | landXmlProvisionalTransaction published an expressId-only copy, and landXmlLoad shifted only expressId on the retained mesh. Both accept the flat MeshData contract. | Route both through applyFederationOffsetToMesh. Provisional publication copies first so rollback and finalization still receive local input. Semantic provenance has its own shape and still shifts at commit. |
| 8. Ratchet and regression | Exercise a second model's provisional publication with local item and material references, then inspect the source mesh. Recount the original inventories. | Two direct arithmetic sites removed. Federation inventory falls from 30 sites in 14 files to 28 in 13. The parser inventory stays at 15 files. |

The regression exercises the MeshData contract at the transaction boundary. It does not establish that a current LandXML producer emits material or item references. The measured result is consolidation of flat-mesh policy.
