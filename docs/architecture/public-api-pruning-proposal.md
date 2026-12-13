# Public API pruning proposal (Part 5b)

Charter: #13377 (Part 5/10). Baseline `scripts/api-surface.json` at `12131f40af`, generated 2026-12-13. **Proposal only: nothing here is deleted by the Part 5 cleanup PRs.** Every removal below is a breaking change for external consumers and needs maintainer sign-off before a PR is opened.

## How to read this

Each of the 8890 hand-written symbols in the snapshot was searched for in every tracked `.ts/.tsx/.js/.mjs/.html/.md` file **outside the owning package** that mentions the same module specifier (`@ifc-lite/<pkg>` or the exact subpath key). A file counts as a consumer if it names the symbol anywhere. That over-counts (a same-named local also counts), so a symbol reported as unused really has no in-repo consumer. It cannot see npm consumers outside this repository, which is why nothing here is a delete order.

| Tier | Definition | Proposed action |
|---|---|---|
| **A** | No consumer outside the package (code, tests or docs) **and** the name occurs at most twice in the package `src` (declaration plus export), so nothing inside uses it either. The name is surfaced by one subpath key only. | Delete the code and the export. |
| **B** | No consumer outside the package, but the package itself uses it. | Stop exporting it (keep the code). |
| **C** | Consumed only by tests or docs outside the package, **or documented in the owning package README or docs**. | Decide per symbol; usually keep (documented API), or move the test to the owning package. |
| **M** | The same name is exported from more than one subpath key (a re-export or alias). | Prune only together with every alias. |

"Value" means function, class, const or enum. Types and interfaces are counted separately because a type that appears in the signature of a kept export must stay nameable by consumers; types are only proposed when they are Tier A. A Tier A entry marked "own tests" is exercised only by the owning package tests, so deleting it deletes those tests with it.

## Not proposed

- **Generated schema surfaces** (7023 symbols: `@ifc-lite/codegen/{ifc2x3,ifc4,ifc4x3}` and `@ifc-lite/validate/{ifc2x3,ifc4,ifc4x3}/zod`) mirror the EXPRESS schemas one to one. They are the product, not dead code.
- Any symbol with a code consumer in the repository (4007 symbols).
- Entry points loaded by name at runtime. `@ifc-lite/sdk` loads `drawing-2d`, `bcf`, `ids`, `ids-authoring`, `lists`, `data` and `sandbox` through computed `import(name)`, so their consumers are invisible to a static scan; treat Tier A/B there as a lower-confidence signal until the dynamic call sites are listed.

## Summary by package

Bump class: `0.x` needs a **minor** bump (pre-1.0 semver treats minors as breaking); `>=1.0` needs a **major** bump.

| Package | Version | Bump | Hand-written symbols | A value | A type | B value | B type | C | M |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|
| `@ifc-lite/parser` | 11.4.3 | major | 1358 | 3 | 3 | 207 | 386 | 132 | 19 |
| `@ifc-lite/collab` | 0.11.1 | minor | 406 | 28 | 32 | 21 | 51 | 52 | 141 |
| `@ifc-lite/validate` | 0.1.2 | minor | 147 | 7 | 4 | 61 | 25 | 32 | 10 |
| `@ifc-lite/drawing-2d` | 6.0.0 | major | 371 | 11 | 6 | 45 | 85 | 32 | 1 |
| `@ifc-lite/create` | 6.3.0 | major | 680 | 2 | 10 | 32 | 181 | 28 | 0 |
| `@ifc-lite/collab-server` | 0.9.3 | minor | 141 | 3 | 2 | 35 | 63 | 23 | 13 |
| `@ifc-lite/ids-authoring` | 0.3.18 | minor | 323 | 6 | 3 | 29 | 148 | 49 | 9 |
| `@ifc-lite/geometry` | 10.1.0 | major | 234 | 5 | 21 | 11 | 25 | 8 | 9 |
| `@ifc-lite/rules` | 0.8.14 | minor | 175 | 3 | 2 | 31 | 38 | 8 | 1 |
| `@ifc-lite/extensions` | 0.13.0 | minor | 378 | 8 | 3 | 22 | 90 | 31 | 81 |
| `@ifc-lite/mcp` | 0.38.0 | minor | 251 | 0 | 1 | 31 | 26 | 17 | 135 |
| `@ifc-lite/host-protocol` | 2.1.0 | major | 107 | 5 | 9 | 14 | 38 | 9 | 0 |
| `@ifc-lite/sdk` | 11.2.0 | major | 491 | 0 | 5 | 21 | 87 | 34 | 56 |
| `@ifc-lite/renderer` | 9.0.0 | major | 583 | 4 | 0 | 22 | 26 | 42 | 321 |
| `@ifc-lite/clash` | 3.2.4 | major | 162 | 2 | 5 | 16 | 33 | 23 | 1 |
| `@ifc-lite/ifcx` | 4.8.1 | major | 115 | 3 | 4 | 12 | 17 | 9 | 0 |
| `@ifc-lite/server-client` | 6.2.2 | major | 77 | 0 | 12 | 6 | 14 | 12 | 6 |
| `@ifc-lite/flow` | 0.9.1 | minor | 135 | 2 | 2 | 13 | 21 | 3 | 1 |
| `@ifc-lite/a2ui` | 0.3.0 | minor | 77 | 3 | 6 | 8 | 4 | 2 | 0 |
| `@ifc-lite/ids-agent` | 0.3.13 | minor | 90 | 9 | 1 | 5 | 45 | 14 | 3 |
| `@ifc-lite/pointcloud` | 0.16.0 | minor | 110 | 1 | 0 | 12 | 22 | 23 | 18 |
| `@ifc-lite/flow-nodes` | 0.14.2 | minor | 68 | 0 | 1 | 11 | 9 | 3 | 0 |
| `@ifc-lite/charts` | 0.9.2 | minor | 76 | 0 | 4 | 8 | 4 | 5 | 4 |
| `@ifc-lite/flood-check` | 0.2.1 | minor | 89 | 1 | 0 | 10 | 38 | 22 | 2 |
| `@ifc-lite/data` | 7.2.0 | major | 194 | 6 | 1 | 4 | 19 | 7 | 1 |
| `@ifc-lite/cache` | 3.9.0 | major | 60 | 0 | 0 | 9 | 12 | 10 | 0 |
| `@ifc-lite/rhino3dm` | 0.2.0 | minor | 42 | 0 | 8 | 0 | 11 | 7 | 0 |
| `@ifc-lite/oauth-pkce` | 0.3.0 | minor | 29 | 0 | 0 | 8 | 7 | 1 | 0 |
| `@ifc-lite/codegen` | 1.21.2 | major | 43 | 3 | 0 | 5 | 15 | 7 | 8 |
| `@ifc-lite/wasm` | 16.0.0 | major | 438 | 0 | 5 | 0 | 0 | 102 | 257 |
| `@ifc-lite/mutations` | 4.2.3 | major | 82 | 0 | 1 | 4 | 20 | 7 | 2 |
| `@ifc-lite/tiles3d` | 0.2.0 | minor | 36 | 0 | 0 | 4 | 16 | 7 | 0 |
| `@ifc-lite/ai` | 0.2.4 | minor | 52 | 0 | 0 | 4 | 8 | 2 | 0 |
| `@ifc-lite/opencde-foundation` | 0.4.0 | minor | 38 | 0 | 0 | 3 | 3 | 0 | 0 |
| `@ifc-lite/load-trace` | 0.4.0 | minor | 49 | 0 | 0 | 3 | 17 | 1 | 1 |
| `@ifc-lite/export` | 7.2.0 | major | 125 | 0 | 0 | 3 | 31 | 14 | 6 |
| `@ifc-lite/bcf-api` | 0.5.0 | minor | 58 | 1 | 2 | 0 | 22 | 4 | 0 |
| `@ifc-lite/sandbox` | 4.1.0 | major | 66 | 0 | 0 | 2 | 8 | 4 | 14 |
| `@ifc-lite/query` | 2.5.8 | major | 32 | 1 | 0 | 1 | 3 | 2 | 0 |
| `@ifc-lite/merge` | 0.5.2 | minor | 46 | 0 | 0 | 2 | 14 | 6 | 1 |
| `@ifc-lite/geodata-ch` | 0.2.0 | minor | 48 | 0 | 0 | 2 | 16 | 13 | 0 |
| `@ifc-lite/geo` | 0.2.0 | minor | 52 | 0 | 0 | 2 | 9 | 1 | 0 |
| `@ifc-lite/source-msgraph` | 0.4.2 | minor | 5 | 0 | 0 | 1 | 1 | 0 | 0 |
| `@ifc-lite/source-dropbox` | 0.4.2 | minor | 5 | 0 | 0 | 1 | 1 | 0 | 0 |
| `@ifc-lite/source-dalux` | 0.6.0 | minor | 2 | 0 | 0 | 1 | 0 | 0 | 0 |
| `@ifc-lite/semantic` | 0.2.6 | minor | 93 | 1 | 0 | 0 | 19 | 5 | 1 |
| `@ifc-lite/ids` | 4.0.10 | major | 115 | 1 | 0 | 0 | 20 | 9 | 0 |
| `@ifc-lite/bcf` | 6.2.0 | major | 69 | 0 | 1 | 0 | 5 | 9 | 0 |
| `@ifc-lite/wasm-lifecycle` | 0.3.0 | minor | 21 | 0 | 0 | 0 | 8 | 0 | 0 |
| `@ifc-lite/spatial` | 1.16.2 | major | 11 | 0 | 0 | 0 | 1 | 1 | 0 |
| `@ifc-lite/source-buildagil` | 0.2.2 | minor | 2 | 0 | 0 | 0 | 1 | 0 | 0 |
| `@ifc-lite/source-bimcollab` | 0.2.2 | minor | 15 | 0 | 0 | 0 | 3 | 2 | 0 |
| `@ifc-lite/source-autodesk` | 0.2.3 | minor | 4 | 0 | 0 | 0 | 2 | 0 | 0 |
| `@ifc-lite/site-context` | 0.1.1 | minor | 32 | 0 | 0 | 0 | 9 | 6 | 0 |
| `@ifc-lite/server-bin` | 4.2.2 | major | 13 | 0 | 0 | 0 | 3 | 9 | 0 |
| `@ifc-lite/plugin-api` | 0.7.0 | minor | 39 | 0 | 0 | 0 | 3 | 1 | 0 |
| `@ifc-lite/oci` | 0.3.0 | minor | 27 | 0 | 0 | 0 | 11 | 2 | 0 |
| `@ifc-lite/lists` | 3.3.13 | major | 37 | 0 | 0 | 0 | 1 | 6 | 0 |
| `@ifc-lite/georef-check` | 0.3.1 | minor | 33 | 0 | 0 | 0 | 11 | 2 | 1 |
| `@ifc-lite/embed-sdk` | 1.15.2 | major | 9 | 0 | 0 | 0 | 1 | 8 | 0 |
| `@ifc-lite/documents-api` | 0.2.2 | minor | 40 | 0 | 0 | 0 | 28 | 8 | 0 |
| `@ifc-lite/diff` | 0.13.12 | minor | 75 | 0 | 0 | 0 | 8 | 2 | 2 |
| **Total** | | | 8890 | 119 | 154 | 742 | 1843 | 900 | 1125 |

## Proposal for `0.x` packages (minor bump)

### `@ifc-lite/collab` 0.11.1

**Tier A: delete (60)**. No importer of the specifier outside `packages/collab` names these.

- `@ifc-lite/collab`: `AttachHistoryOptions` (interface), `AutomergeHistorySidecarOptions` (interface), `BindMutationsOptions` (interface), `BranchTree` (interface), `BridgeEvent` (interface), `CSGBoolean` (type), `ConflictDetectorOptions` (interface), `ConflictUIBridge` (interface), `ConflictUIBridgeOptions` (interface), `CreateCSGTreeOptions` (interface), `CreateEntityOptions` (interface), `CreateRelationshipOptions` (interface), `DEFAULT_BUDGET` (const), `DeriveOptions` (interface), `DeterminismReport` (interface), `ExportAndLeaveOptions` (interface), `FederationSessionOptions` (interface), `ForkOptions` (interface), `HistoryDriver` (interface), `HttpBlobStoreOptions` (interface), `IndexedDbBlobStoreOptions` (interface), `Kernel` (type), `KeyRing` (interface), `KeyRingOptions` (interface), `LEGACY_MODEL_SLOT_ID` (const), `LatencyChannel` (interface), `LatencyParams` (interface), `LayeredBlobStore` (class, own tests), `MergeReport` (interface, own tests), `MountPresenceInViewerOptions` (interface), `NumericFederationRegistry` (interface, own tests), `RectProfile` (interface), `ResolutionContext` (interface), `SweepOptions` (interface), `Teardown` (type, own tests), `addClassification` (function, own tests), `addMaterial` (function, own tests), `bumpGeometryVersion` (function, own tests), `cascadeDeleteRelationships` (function, own tests), `clearGeometryRef` (function, own tests), `createMapBackedResolver` (function, own tests), `deleteGeometry` (function), `deleteRelationship` (function), `exportRoomKey` (function, own tests), `geometryToJSON` (function, own tests), `getAnnotation` (function, own tests), `getTargets` (function, own tests), `importRoomKey` (function, own tests), `iterGeometries` (function), `measureColdLoad` (function), `measureSingleAttrUpdateBytes` (function), `measureStateBytes` (function), `moveEntity` (function, own tests), `passThroughResolver` (const, own tests), `readBranchMeta` (function, own tests), `removeClassification` (function, own tests), `removeMaterial` (function, own tests), `runPerfBenchmarks` (function), `setGeometryBlobHash` (function, own tests), `slotIdOfPath` (function, own tests)

**Tier B: de-export values (21)**. Used inside the package only.

- `@ifc-lite/collab`: `CollabSessionDisposedError`, `ENTITY_KEY`, `GEOMETRY_KEY`, `HistoryDriverDetachedError`, `PLACEMENT_BASELINE_META`, `RELATIONSHIP_KEY`, `annotationToJSON`, `assertSchemaInvariants`, `createNumericRegistryAdapter`, `cylinder`, `extrudedAreaSolid`, `getRelationship`, `hashMesh`, `metaMap`, `modelsMap`, `placementToMatrix`, `planBlobSweep`, `relationshipsMap`, `revolvedAreaSolid`, `roomSocketUrl`, `upsertGeometry`

### `@ifc-lite/validate` 0.1.2

**Tier A: delete (11)**. No importer of the specifier outside `packages/validate` names these.

- `@ifc-lite/validate`: `loadSchema` (function, own tests)
- `@ifc-lite/validate/runtime`: `GlobalRuleFn` (type), `SimpleTypeName` (type), `UniqueMeta` (interface), `UnsupportedRule` (interface), `assignArray` (function, own tests), `atan` (function), `intDiv` (function), `odd` (function), `pos` (function), `pow` (function)

**Tier B: de-export values (61)**. Used inside the package only.

- `@ifc-lite/validate`: `releaseFor`, `validateModel`
- `@ifc-lite/validate/runtime`: `BinaryValue`, `DERIVED`, `EntityInstance`, `EvaluationError`, `IS_SET`, `LOWER_BOUND`, `Ref`, `ResolvedEntity`, `StepInteger`, `StepRecordError`, `Typed`, `UNKNOWN`, `abs`, `acos`, `aggregateResult`, `asin`, `blength`, `caseSelector`, `complex`, `conformsText`, `copyAggregate`, `cos`, `dataStoreRecords`, `detachedModel`, `div`, `fromAuthoring`, `hiindex`, `int`, `interval`, `isAggregate`, `le`, `log10`, `log2`, `logical`, `loindex`, `lowerBound`, `lt`, `markSet`, `mod`, `neg`, `notSame`, `num`, `nvl`, `prim`, `readStepRecord`, `setAttr`, `setIndex`, `sin`, `slice`, `splitStepRecords`, `sqrt`, `stepTextRecords`, `sub`, `tan`, `typeRuleRefinement`, `uniqueItems`, `withIndex`, `withLowerBound`, `xor`

### `@ifc-lite/collab-server` 0.9.3

**Tier A: delete (5)**. No importer of the specifier outside `packages/collab-server` names these.

- `@ifc-lite/collab-server`: `BlobRefScan` (interface), `PlanBlobGcOptions` (interface), `denyAll` (const), `encodeSignedFrame` (function, own tests), `verifyWithReplayProtector` (function, own tests)

**Tier B: de-export values (35)**. Used inside the package only.

- `@ifc-lite/collab-server`: `CONTENT_DIGEST_REGEX`, `DEFAULT_BLOB_GC_GRACE_MS`, `DEFAULT_RETENTION`, `LayerPushError`, `MetricsRegistry`, `allowAnonymousEditor`, `applyBlobGc`, `applyRetention`, `applySecurityHeaders`, `assertPushableLayer`, `assertReportDigest`, `canWrite`, `collectLiveBlobRefs`, `collectPersistedBlobRefs`, `computeHmac`, `createRateLimiter`, `createRoomTokenRegistryAuthorizer`, `createSecureHttpServer`, `decodeSignedFrame`, `defaultMetrics`, `emitRegistryEvent`, `handleBlobRequest`, `handleKickRequest`, `handleLayerRegistryRequest`, `handleReleaseRequest`, `handleRevokeRequest`, `handleTokenMintRequest`, `harvestUpdatePaths`, `planBlobGc`, `planRetention`, `resolveBlobGcConfig`, `secureHttpHandler`, `shortHash`, `signRegistryEvent`, `startBlobGc`

### `@ifc-lite/ids-authoring` 0.3.18

**Tier A: delete (9)**. No importer of the specifier outside `packages/ids-authoring` names these.

- `@ifc-lite/ids-authoring`: `DiffEntryKind` (type), `NodeKind` (type), `OpOfKind` (type), `beginTransaction` (function, own tests), `createMemoryPersistenceAdapter` (function, own tests), `entityChoices` (function, own tests), `fromPersisted` (function, own tests), `isReleasedContent` (function, own tests), `toPersisted` (function, own tests)

**Tier B: de-export values (29)**. Used inside the package only.

- `@ifc-lite/ids-authoring`: `BSDD_API_BASE`, `BSDD_DATA_TYPES`, `BsddMappingError`, `DEFAULT_HISTORY_LIMIT`, `DraftError`, `OPS_VERSION`, `PERSISTED_FORMAT`, `REVISION_LOG_FORMAT`, `RevisionError`, `SIDECAR_FILENAME`, `SIDECAR_SNAPSHOT_VERSION`, `STUDIO_SCHEMA_VERSION`, `URI_HEALTH_TTL_MS`, `checkoutRevision`, `createBsddUriIndex`, `createMemoryBsddStore`, `describeChange`, `effectiveProperties`, `expectationMismatch`, `extractMentions`, `facetLabel`, `findRevision`, `fingerprintIds`, `headRevision`, `lintDocsUrl`, `mapBsddDataType`, `selectCases`, `splitRelatedEntity`, `verifyNodeIndex`

### `@ifc-lite/rules` 0.8.14

**Tier A: delete (5)**. No importer of the specifier outside `packages/rules` names these.

- `@ifc-lite/rules`: `RequirementTextResult` (type), `RunRuleSetOptions` (interface), `addHierarchyStoreyToRule` (function, own tests), `mergeStoreyRefs` (function), `pickPredefinedType` (function)

**Tier B: de-export values (31)**. Used inside the package only.

- `@ifc-lite/rules`: `NEGATED_VALUE_OP`, `NO_MODEL_TAGS`, `RULE_SET_VERSION`, `combineRuleResults`, `defaultStoreyName`, `elevationOf`, `flattenPsets`, `flattenQtys`, `isModelScopedRule`, `isNumericArrayLike`, `iterateAllExpressIds`, `matchAttributeRule`, `matchClassificationRule`, `matchQuantityRule`, `matchStringAnyNone`, `materialiseNumericIterable`, `modelPrunedUnderAnd`, `nameMatches`, `numericOpMatches`, `orderRulesByCost`, `parseRequirement`, `parseRuleBlock`, `readSubject`, `readSubjectWhole`, `setOpMatches`, `storeyMatchesRefs`, `stringifyValue`, `throwAbort`, `toNumericIterable`, `unionByStorey`, `valueOpMatches`

### `@ifc-lite/extensions` 0.13.0

**Tier A: delete (11)**. No importer of the specifier outside `packages/extensions` names these.

- `@ifc-lite/extensions`: `ACTION_INTENTS` (const), `AuditActivationEvent` (interface), `InMemoryExtensionStorage` (class, own tests), `IntentSequence` (type), `KeyKind` (type), `dryRunLimits` (function), `overlayParagraphDiff` (function), `renderDiagnostics` (function), `summariseDiagnostics` (function), `topPatterns` (function, own tests), `validatePlan` (function, own tests)

**Tier B: de-export values (22)**. Used inside the package only.

- `@ifc-lite/extensions`: `CURATED_PROMPTS`, `DRY_RUN_RATIOS`, `EntrySourceError`, `INFERENCE_CATALOGUE`, `PRODUCTION_BUDGET`, `TARGETS`, `capabilitiesToPermissions`, `diffFlavors`, `evaluateCompatibility`, `extractBundlePieces`, `findAffected`, `groupDiagnostics`, `hexEqual`, `isKnownNamespace`, `lookupNamespaceMethod`, `migrateSavedScripts`, `mineSequences`, `parseBundleOutput`, `scorePattern`, `scorePatterns`, `splitSessions`, `suggestedCommandId`

### `@ifc-lite/mcp` 0.38.0

**Tier A: delete (1)**. No importer of the specifier outside `packages/mcp` names these.

- `@ifc-lite/mcp/bridge-protocol`: `PairingFragment` (interface)

**Tier B: de-export values (31)**. Used inside the package only.

- `@ifc-lite/mcp`: `AllowAllAuth`, `BearerTokenAuth`, `DEFAULT_CONFIG`, `FULL_ACCESS`, `NOOP_PROGRESS`, `PromptRegistry`, `ResourceRegistry`, `SILENT_LOGGER`, `ToolRegistry`, `ViewerManager`, `buildDefaultPromptRegistry`, `buildDefaultResourceRegistry`, `buildDefaultToolRegistry`, `modelAllowed`, `readOnlyScope`, `routeConsoleToStderr`, `scopeAllows`
- `@ifc-lite/mcp/bridge-protocol`: `BRIDGE_FEATURES`, `BRIDGE_RESERVED_TOOLS`, `BRIDGE_STATUS_TOOL`, `BRIDGE_UI_EVENTS_TOOL`, `MAX_MCP_TOOL_NAME`, `TAB_SHOW_UI_TOOL`, `TAB_TOOL_PREFIX`, `UI_EVENT_LIMITS`, `a2uiSurfaceId`
- `@ifc-lite/mcp/browser`: `isBlank`
- `@ifc-lite/mcp/cli-args`: `MCP_BOOLEAN_FLAGS`, `MCP_VALUE_FLAGS`, `bridgeConflict`, `parseArgs`

### `@ifc-lite/a2ui` 0.3.0

**Tier A: delete (9)**. No importer of the specifier outside `packages/a2ui` names these.

- `@ifc-lite/a2ui`: `DEFAULT_MAX_GROUPS` (const, own tests), `FollowUp` (interface), `FunctionEffect` (type), `FunctionPolicy` (interface), `StatSpec` (interface), `describeQuery` (function, own tests)
- `@ifc-lite/a2ui/agent`: `IfcAgent` (interface), `IfcStreamOptions` (interface)
- `@ifc-lite/a2ui/catalog`: `IFC_COMPONENT_NAMES` (const)

**Tier B: de-export values (8)**. Used inside the package only.

- `@ifc-lite/a2ui/catalog`: `BASIC_FUNCTION_NAMES`, `ColumnSchema`, `IFC_CATALOG_INSTRUCTIONS`, `IFC_COMPONENT_APIS`, `IFC_FUNCTION_APIS`, `IfcQuerySchema`, `QueryConditionSchema`, `RefsSchema`

### `@ifc-lite/flow` 0.9.1

**Tier A: delete (4)**. No importer of the specifier outside `packages/flow` names these.

- `@ifc-lite/flow`: `Placement` (interface), `Polyline` (interface), `trackedSetFrom` (function, own tests), `withTrackedSet` (function, own tests)

**Tier B: de-export values (13)**. Used inside the package only.

- `@ifc-lite/flow`: `CrossProductTooLarge`, `DEFAULT_MAX_CROSS`, `FlowCycleError`, `ORPHAN_NODE_ID`, `SINGLE_BRANCH`, `TrackingPinMismatch`, `asGroup`, `assemble`, `digestFlowData`, `emptyTrackedSet`, `isTrackedSet`, `planLift`, `planTracking`

### `@ifc-lite/ids-agent` 0.3.13

**Tier A: delete (10)**. No importer of the specifier outside `packages/ids-agent` names these.

- `@ifc-lite/ids-agent/anthropic`: `buildAnthropicParams` (function, own tests), `fromAnthropicMessage` (function), `toAnthropicMessages` (function), `toAnthropicTools` (function)
- `@ifc-lite/ids-agent/openai`: `OpenAiAdapterConfig` (interface), `fromChatResponse` (function, own tests), `toChatMessages` (function, own tests)
- `@ifc-lite/ids-agent/testing`: `createFakeBsddClient` (function, own tests), `createFakeModelBridge` (function, own tests), `lastResults` (function, own tests)

**Tier B: de-export values (5)**. Used inside the package only.

- `@ifc-lite/ids-agent`: `ALL_TOOLS`, `DEFAULT_AGENT_MODEL`, `MODES`, `firstChoice`, `systemPrompt`

### `@ifc-lite/pointcloud` 0.16.0

**Tier A: delete (1)**. No importer of the specifier outside `packages/pointcloud` names these.

- `@ifc-lite/pointcloud`: `stripE57PageCrc` (function)

**Tier B: de-export values (12)**. Used inside the package only.

- `@ifc-lite/pointcloud`: `E57StreamingSource`, `LAS_CLASS_COUNT`, `copcNodeBounds`, `decodeAsciiPointsFromText`, `decodeE57`, `decodeLasPoints`, `decodePointsArray`, `decodePointsBase64`, `parseE57FileHeader`, `parseE57Xml`, `probeAsciiPointsLayout`, `sampleMaxRgbChannel`

### `@ifc-lite/charts` 0.9.2

**Tier A: delete (4)**. No importer of the specifier outside `packages/charts` names these.

- `@ifc-lite/charts`: `BucketedChartSpec` (interface), `ChartAggregate` (type), `ChartMeasure` (interface), `ElementCountChartSpec` (interface)

**Tier B: de-export values (8)**. Used inside the package only.

- `@ifc-lite/charts`: `ELEMENT_DATASET_COLUMNS`, `OTHER_BUCKET_COLOR`, `OTHER_BUCKET_KEY`, `assignColors`, `emptyPalette`, `isoWeekKey`, `paletteColor`, `sturgesBins`

### `@ifc-lite/flow-nodes` 0.14.2

**Tier A: delete (1)**. No importer of the specifier outside `packages/flow-nodes` names these.

- `@ifc-lite/flow-nodes`: `DocumentMapping` (interface)

**Tier B: de-export values (11)**. Used inside the package only.

- `@ifc-lite/flow-nodes`: `MIN_REDACTED_SECRET_LENGTH`, `VALUE_TYPE_BY_COLUMN_TYPE`, `columnTypeOf`, `forgetGlobalId`, `rememberGlobalId`, `requireCapability`, `resolveByGlobalId`, `toRef`, `toSdkRef`
- `@ifc-lite/flow-nodes/ai`: `AI_CAPABILITY`
- `@ifc-lite/flow-nodes/influx`: `dataTable`

### `@ifc-lite/flood-check` 0.2.1

**Tier A: delete (1)**. No importer of the specifier outside `packages/flood-check` names these.

- `@ifc-lite/flood-check`: `BAFU_SCALE_LIMIT_DENOMINATOR` (const)

**Tier B: de-export values (10)**. Used inside the package only.

- `@ifc-lite/flood-check`: `BAFU_CRS`, `BAFU_LAYER`, `BAFU_LICENCE`, `BAFU_RETURN_PERIOD`, `BAFU_TITLE`, `ELEMENT_PSET`, `FloodCheckError`, `SITE_PSET`, `buildingLabel`, `compareLevel`

### `@ifc-lite/oauth-pkce` 0.3.0

**Tier B: de-export values (8)**. Used inside the package only.

- `@ifc-lite/oauth-pkce`: `OAuthAuthorizationError`, `OAuthError`, `OAuthRedirectOriginError`, `OAuthStateMismatchError`, `TokenExchangeError`, `createPkcePair`, `generateCodeVerifier`, `generateState`

### `@ifc-lite/rhino3dm` 0.2.0

**Tier A: delete (8)**. No importer of the specifier outside `packages/rhino3dm` names these.

- `@ifc-lite/rhino3dm`: `RhinoBlock` (interface), `RhinoEarthAnchor` (interface), `RhinoGroup` (interface), `RhinoLayer` (interface), `RhinoMaterial` (interface), `RhinoMesh` (interface), `RhinoObjectAttributes` (interface), `RhinoSettings` (interface)

### `@ifc-lite/ai` 0.2.4

**Tier B: de-export values (4)**. Used inside the package only.

- `@ifc-lite/ai`: `DEFAULT_JSON_OUTPUT_LIMITS`, `remainingBudget`, `reserveRequest`, `settleRequest`

### `@ifc-lite/tiles3d` 0.2.0

**Tier B: de-export values (4)**. Used inside the package only.

- `@ifc-lite/tiles3d`: `DEFAULT_DECODE_LIMITS`, `SWISSTOPO_BUILDINGS_ATTRIBUTION`, `SWISSTOPO_BUILDINGS_TILESET_URL`, `SWISSTOPO_EXPECTED_COLUMNS`

### `@ifc-lite/bcf-api` 0.5.0

**Tier A: delete (3)**. No importer of the specifier outside `packages/bcf-api` names these.

- `@ifc-lite/bcf-api`: `BcfTokenProvider` (type), `BcfTokenResponse` (interface), `resolveBcfServiceBaseUrl` (function, own tests)

### `@ifc-lite/load-trace` 0.4.0

**Tier B: de-export values (3)**. Used inside the package only.

- `@ifc-lite/load-trace`: `addCounters`, `createPerfCounters`, `estimateCloneBytes`

### `@ifc-lite/opencde-foundation` 0.4.0

**Tier B: de-export values (3)**. Used inside the package only.

- `@ifc-lite/opencde-foundation`: `fetchAndValidate`, `fetchJson`, `resolveFetch`

### `@ifc-lite/geo` 0.2.0

**Tier B: de-export values (2)**. Used inside the package only.

- `@ifc-lite/geo/proj4`: `registeredWktDefinition`, `wktDefinitionInMetres`

### `@ifc-lite/geodata-ch` 0.2.0

**Tier B: de-export values (2)**. Used inside the package only.

- `@ifc-lite/geodata-ch`: `HttpError`, `SWISSALTI3D_VERTICAL_REFERENCE`

### `@ifc-lite/merge` 0.5.2

**Tier B: de-export values (2)**. Used inside the package only.

- `@ifc-lite/merge`: `buildInverseOps`, `componentEntries`

### `@ifc-lite/semantic` 0.2.6

**Tier A: delete (1)**. No importer of the specifier outside `packages/semantic` names these.

- `@ifc-lite/semantic`: `recordsFromResults` (function, own tests)

### `@ifc-lite/source-dalux` 0.6.0

**Tier B: de-export values (1)**. Used inside the package only.

- `@ifc-lite/source-dalux`: `DALUX_MANIFEST`

### `@ifc-lite/source-dropbox` 0.4.2

**Tier B: de-export values (1)**. Used inside the package only.

- `@ifc-lite/source-dropbox`: `DROPBOX_MANIFEST`

### `@ifc-lite/source-msgraph` 0.4.2

**Tier B: de-export values (1)**. Used inside the package only.

- `@ifc-lite/source-msgraph`: `MSGRAPH_MANIFEST`

## Proposal for `>=1.0` packages (major bump)

### `@ifc-lite/parser` 11.4.3

**Tier A: delete (6)**. No importer of the specifier outside `packages/parser` names these.

- `@ifc-lite/parser`: `AutoParseResult` (type), `StepEntityRef` (interface), `complexPropertyCuts` (function, own tests), `getAttributeNameAt` (function), `getClassificationCodeForElement` (function, own tests)
- `@ifc-lite/parser/structural-glyphs`: `StructuralGlyphVec3` (type)

**Tier B: de-export values (207)**. Used inside the package only.

- `@ifc-lite/parser`: `COMPRESSION_MIN_BYTES`, `DEFAULT_AXIS_DRIFT_TOLERANCE`, `DEFAULT_BLOCK_SIZE`, `DEFAULT_CACHE_BYTES`, `EntityIndexBuilder`, `IfcActionRequestTypeEnum`, `IfcActionSourceTypeEnum`, `IfcActionTypeEnum`, `IfcActuatorTypeEnum`, `IfcAddressTypeEnum`, `IfcAirTerminalBoxTypeEnum`, `IfcAirToAirHeatRecoveryTypeEnum`, `IfcAlarmTypeEnum`, `IfcAnalysisModelTypeEnum`, `IfcAnalysisTheoryTypeEnum`, `IfcAssemblyPlaceEnum`, `IfcAudioVisualApplianceTypeEnum`, `IfcBSplineCurveForm`, `IfcBSplineSurfaceForm`, `IfcBeamTypeEnum`, `IfcBenchmarkEnum`, `IfcBoilerTypeEnum`, `IfcBooleanOperator`, `IfcBuildingElementPartTypeEnum`, `IfcBuildingElementProxyTypeEnum`, `IfcBuildingSystemTypeEnum`, `IfcBurnerTypeEnum`, `IfcCableCarrierFittingTypeEnum`, `IfcCableCarrierSegmentTypeEnum`, `IfcCableFittingTypeEnum`, `IfcCableSegmentTypeEnum`, `IfcChangeActionEnum`, `IfcChillerTypeEnum`, `IfcChimneyTypeEnum`, `IfcCoilTypeEnum`, `IfcColumnTypeEnum`, `IfcCommunicationsApplianceTypeEnum`, `IfcComplexPropertyTemplateTypeEnum`, `IfcCompressorTypeEnum`, `IfcCondenserTypeEnum`, `IfcConnectionTypeEnum`, `IfcConstraintEnum`, `IfcConstructionEquipmentResourceTypeEnum`, `IfcConstructionMaterialResourceTypeEnum`, `IfcConstructionProductResourceTypeEnum`, `IfcControllerTypeEnum`, `IfcCooledBeamTypeEnum`, `IfcCoolingTowerTypeEnum`, `IfcCostItemTypeEnum`, `IfcCostScheduleTypeEnum`, `IfcCoveringTypeEnum`, `IfcCrewResourceTypeEnum`, `IfcCurtainWallTypeEnum`, `IfcCurveInterpolationEnum`, `IfcDamperTypeEnum`, `IfcDataOriginEnum`, `IfcDerivedUnitEnum`, `IfcDirectionSenseEnum`, `IfcDiscreteAccessoryTypeEnum`, `IfcDistributionChamberElementTypeEnum`, `IfcDistributionPortTypeEnum`, `IfcDistributionSystemEnum`, `IfcDocumentConfidentialityEnum`, `IfcDocumentStatusEnum`, `IfcDoorPanelOperationEnum`, `IfcDoorPanelPositionEnum`, `IfcDoorStyleConstructionEnum`, `IfcDoorStyleOperationEnum`, `IfcDoorTypeOperationEnum`, `IfcDuctFittingTypeEnum`, `IfcDuctSegmentTypeEnum`, `IfcDuctSilencerTypeEnum`, `IfcElectricApplianceTypeEnum`, `IfcElectricDistributionBoardTypeEnum`, `IfcElectricFlowStorageDeviceTypeEnum`, `IfcElectricGeneratorTypeEnum`, `IfcElectricMotorTypeEnum`, `IfcElectricTimeControlTypeEnum`, `IfcElementAssemblyTypeEnum`, `IfcEngineTypeEnum`, `IfcEvaporativeCoolerTypeEnum`, `IfcEvaporatorTypeEnum`, `IfcEventTriggerTypeEnum`, `IfcEventTypeEnum`, `IfcExternalSpatialElementTypeEnum`, `IfcFanTypeEnum`, `IfcFastenerTypeEnum`, `IfcFilterTypeEnum`, `IfcFireSuppressionTerminalTypeEnum`, `IfcFlowDirectionEnum`, `IfcFlowInstrumentTypeEnum`, `IfcFlowMeterTypeEnum`, `IfcFootingTypeEnum`, `IfcFurnitureTypeEnum`, `IfcGeographicElementTypeEnum`, `IfcGeometricProjectionEnum`, `IfcGlobalOrLocalEnum`, `IfcGridTypeEnum`, `IfcHeatExchangerTypeEnum`, `IfcHumidifierTypeEnum`, `IfcInterceptorTypeEnum`, `IfcInventoryTypeEnum`, `IfcJunctionBoxTypeEnum`, `IfcKnotType`, `IfcLaborResourceTypeEnum`, `IfcLampTypeEnum`, `IfcLayerSetDirectionEnum`, `IfcLightDistributionCurveEnum`, `IfcLightEmissionSourceEnum`, `IfcLightFixtureTypeEnum`, `IfcLoadGroupTypeEnum`, `IfcLogicalOperatorEnum`, `IfcMechanicalFastenerTypeEnum`, `IfcMedicalDeviceTypeEnum`, `IfcMemberTypeEnum`, `IfcMotorConnectionTypeEnum`, `IfcNullStyle`, `IfcObjectTypeEnum`, `IfcObjectiveEnum`, `IfcOccupantTypeEnum`, `IfcOpeningElementTypeEnum`, `IfcOutletTypeEnum`, `IfcPerformanceHistoryTypeEnum`, `IfcPermeableCoveringOperationEnum`, `IfcPermitTypeEnum`, `IfcPhysicalOrVirtualEnum`, `IfcPileConstructionEnum`, `IfcPileTypeEnum`, `IfcPipeFittingTypeEnum`, `IfcPipeSegmentTypeEnum`, `IfcPlateTypeEnum`, `IfcPreferredSurfaceCurveRepresentation`, `IfcProcedureTypeEnum`, `IfcProfileTypeEnum`, `IfcProjectOrderTypeEnum`, `IfcProjectedOrTrueLengthEnum`, `IfcProjectionElementTypeEnum`, `IfcPropertySetTemplateTypeEnum`, `IfcProtectiveDeviceTrippingUnitTypeEnum`, `IfcProtectiveDeviceTypeEnum`, `IfcPumpTypeEnum`, `IfcRailingTypeEnum`, `IfcRampFlightTypeEnum`, `IfcRampTypeEnum`, `IfcRecurrenceTypeEnum`, `IfcReflectanceMethodEnum`, `IfcReinforcingBarRoleEnum`, `IfcReinforcingBarSurfaceEnum`, `IfcReinforcingBarTypeEnum`, `IfcReinforcingMeshTypeEnum`, `IfcRoleEnum`, `IfcRoofTypeEnum`, `IfcSIUnitName`, `IfcSanitaryTerminalTypeEnum`, `IfcSectionTypeEnum`, `IfcSensorTypeEnum`, `IfcSequenceEnum`, `IfcShadingDeviceTypeEnum`, `IfcSimplePropertyTemplateTypeEnum`, `IfcSlabTypeEnum`, `IfcSolarDeviceTypeEnum`, `IfcSpaceHeaterTypeEnum`, `IfcStackTerminalTypeEnum`, `IfcStairFlightTypeEnum`, `IfcStairTypeEnum`, `IfcStateEnum`, `IfcStructuralCurveActivityTypeEnum`, `IfcStructuralCurveMemberTypeEnum`, `IfcStructuralSurfaceActivityTypeEnum`, `IfcStructuralSurfaceMemberTypeEnum`, `IfcSubContractResourceTypeEnum`, `IfcSurfaceFeatureTypeEnum`, `IfcSurfaceSide`, `IfcSwitchingDeviceTypeEnum`, `IfcSystemFurnitureElementTypeEnum`, `IfcTankTypeEnum`, `IfcTaskDurationEnum`, `IfcTendonAnchorTypeEnum`, `IfcTendonTypeEnum`, `IfcTextPath`, `IfcTimeSeriesDataTypeEnum`, `IfcTransformerTypeEnum`, `IfcTransitionCode`, `IfcTransportElementTypeEnum`, `IfcTrimmingPreference`, `IfcTubeBundleTypeEnum`, `IfcUnitEnum`, `IfcUnitaryControlElementTypeEnum`, `IfcUnitaryEquipmentTypeEnum`, `IfcValveTypeEnum`, `IfcVibrationIsolatorTypeEnum`, `IfcVoidingFeatureTypeEnum`, `IfcWasteTerminalTypeEnum`, `IfcWindowPanelOperationEnum`, `IfcWindowPanelPositionEnum`, `IfcWindowStyleConstructionEnum`, `IfcWindowStyleOperationEnum`, `IfcWindowTypeEnum`, `IfcWindowTypePartitioningEnum`, `IfcWorkCalendarTypeEnum`, `IfcWorkPlanTypeEnum`, `IfcWorkScheduleTypeEnum`, `RelationshipExtractor`, `buildDropCensus`, `extractGeoreferenceCandidates`, `getCoordinateSystemDescription`, `resolveMaterialDefId`

### `@ifc-lite/drawing-2d` 6.0.0

**Tier A: delete (17)**. No importer of the specifier outside `packages/drawing-2d` names these.

- `@ifc-lite/drawing-2d`: `ArchitecturalDrawing2D` (interface), `ArchitecturalLineStyle` (type), `DEFAULT_SHADING_DPI` (const, own tests), `DrawingContext` (interface), `GeneratorProgress` (interface), `LINE_PATTERN_DASH_ARRAYS` (const), `LineWeightConfig` (interface), `Polyline2D` (interface), `boundsValid` (function, own tests), `deduplicateLines` (function, own tests), `linesCollinear` (function), `parseEntityKey` (function), `point2DEquals` (function), `point2DScale` (function), `projectPointOnLine` (function, own tests), `splitLineAtParams` (function, own tests), `vec3Equals` (function)

**Tier B: de-export values (45)**. Used inside the package only.

- `@ifc-lite/drawing-2d`: `DoorSymbolGenerator`, `IFC_TYPE_WEIGHTS`, `LINE_WEIGHT_CONFIG`, `LayerMapper`, `LineStyler`, `LineWeightAssigner`, `OpeningFilter`, `OpeningRelationshipBuilder`, `SymbolRenderer`, `WindowSymbolGenerator`, `aciToCss`, `bandVisibility`, `buildLevelMarkers`, `calculateOptimalDivisions`, `classifyDepthRange`, `classifySegmentBand`, `ensureCCW`, `ensureCW`, `formatLevel`, `getDefaultFrame`, `getDefaultTitleBlock`, `getFillingElement`, `getOpeningsForHost`, `getProjectionAxes`, `getViewDirectionForPlane`, `isCounterClockwise`, `isDoorOrWindow`, `isFeatureElementType`, `isOpeningElement`, `joinLikeCuts`, `mergeCollinearLines`, `mergeDrawingLines`, `northArrowRotationFromTrueNorth`, `outlineToProjectionLines`, `point2DCross`, `point2DDot`, `point2DLength`, `point2DLerp`, `point2DNormalize`, `polygonSignedArea`, `reversePolygon`, `signedAxisDepth`, `signedDepth`, `supportsLevelMarkers`, `vec3Lerp`

### `@ifc-lite/create` 6.3.0

**Tier A: delete (12)**. No importer of the specifier outside `packages/create` names these.

- `@ifc-lite/create`: `AutoSpaceDetectOptions` (interface), `AutoSpaceSegment` (interface), `AutoSpaceVec2` (type), `DuplicateVec3` (type), `LandXmlIfcAlignmentSegment` (interface), `LandXmlIfcPlan` (interface), `LandXmlIfcPlanPoint` (interface), `LandXmlIfcPoint` (interface, own tests), `LandXmlIfcSurfaceElement` (interface), `TRANSVERSE_MERCATOR_BOUNDS` (const, own tests), `WallJoinKind` (type), `wallJoinTargetFromBuild` (function, own tests)

**Tier B: de-export values (32)**. Used inside the package only.

- `@ifc-lite/create`: `ALIGNMENT_POSITION_TOLERANCE_M`, `DEFAULT_STOREY_HEIGHT`, `EXPLICIT_BINDING`, `GENERATED_SPACE_OBJECTTYPE`, `MIN_STOREY_SPACING`, `addRelConnectsPathElementsToStore`, `addStoreyRefusal`, `applyWallJoinToStore`, `checkCoordinateOrder`, `cogoPointResolver`, `collectLeafRepresentationItems`, `copyRefusal`, `describeElevation`, `effectiveLayerSetThickness`, `emitWallAxisRepresentation`, `emitWallBodyProfile`, `existingSpaceFootprintsByStorey`, `hostedFillTypeName`, `isAlignmentRecord`, `landXmlGlobalId`, `mapAlignments`, `offsetRoomFootprint`, `previewTypeLayerImpact`, `refusalReason`, `retireProductShape`, `stairFlightOutline`, `storeyContents`, `storeyLevelPlanSignature`, `storeySpacingAbove`, `typeHostedFillInStore`, `wallBodyLateralRange`, `wallJoinWallFromParams`

### `@ifc-lite/geometry` 10.1.0

**Tier A: delete (26)**. No importer of the specifier outside `packages/geometry` names these.

- `@ifc-lite/geometry`: `SpatialPlacementResult` (type), `SpatialReferenceConfidence` (type), `SymbolicDataByEntity` (interface), `SymbolicRepIdentifier` (type), `applySpatialPlacement` (function, own tests), `isWasmRuntimeUnrecoverableError` (function, own tests), `pickWorkerCount` (function)
- `@ifc-lite/geometry/compact-shell`: `boundsView` (function, own tests), `retainedDecode` (function)
- `@ifc-lite/geometry/rtc-rebase`: `RtcConvergeResult` (interface)
- `@ifc-lite/geometry/scan-proposals`: `DetectionRef` (interface), `ProposalBasis` (type), `ProposalFit` (interface), `ProposalGeometry` (type), `ScanProposalEngine` (type, own tests), `ScanProposalOptions` (interface), `ScanProposalStats` (interface)
- `@ifc-lite/geometry/scan-segmentation`: `ScanAxisOrientation` (type), `ScanFacets` (interface), `ScanNormalSource` (type), `ScanPlaneExtent` (interface), `ScanPlaneOrientation` (type), `ScanPointInput` (interface), `ScanSegmentationEngine` (type, own tests), `ScanSegmentationOptions` (interface)
- `@ifc-lite/geometry/scout`: `PrefixScoutOptions` (interface)

**Tier B: de-export values (11)**. Used inside the package only.

- `@ifc-lite/geometry`: `BufferBuilder`, `WASM_RUNTIME_UNRECOVERABLE_EVENT`, `globalInstancingApplies`, `isWasmRuntimeTrap`, `mergeGeometryDiagnostics`, `readGlobalInstancingFlag`
- `@ifc-lite/geometry/compact-shell`: `decodeCompactMesh`, `processBatchBounds`
- `@ifc-lite/geometry/geometry-class`: `GEOM_CLASS_LAYER_SLICE`, `GEOM_CLASS_ORPHAN_TYPE`
- `@ifc-lite/geometry/rtc-rebase`: `rtcRebaseDeltaYup`

### `@ifc-lite/host-protocol` 2.1.0

**Tier A: delete (14)**. No importer of the specifier outside `packages/host-protocol` names these.

- `@ifc-lite/host-protocol`: `EventLog` (type), `HelloVerdict` (type, own tests), `PROTOCOL_MAJOR` (const), `PROTOCOL_MINOR` (const), `V1HostRequest` (type, own tests), `V1ViewerMessage` (type, own tests), `V1_OUTBOUND_TYPES` (const, own tests), `V1_VERSION` (const), `V2Event` (type, own tests), `V2HostMessage` (type), `V2Reply` (type), `V2Request` (type, own tests), `V2ViewerMessage` (type), `isHostHello` (function)

**Tier B: de-export values (14)**. Used inside the package only.

- `@ifc-lite/host-protocol`: `CAPABILITIES`, `EVENT_TYPES`, `MAX_REQUEST_ID_LENGTH`, `MAX_RESUME_EVENTS`, `MAX_STREAM_LENGTH`, `REQUEST_PAYLOAD_CHECKS`, `REQUEST_TYPES`, `codePointLength`, `isCompatible`, `isExactOrigin`, `isProtocolVersion`, `isRequestId`, `readCapabilities`, `readResume`

### `@ifc-lite/renderer` 9.0.0

**Tier A: delete (4)**. No importer of the specifier outside `packages/renderer` names these.

- `@ifc-lite/renderer/gpu-tessellation`: `IDENTITY_3X4` (const, own tests), `MAX_FAST_EXTRUSION_SEGMENTS` (const), `dispatchGpuMeshPlacement` (function, own tests), `packMeshPlacements` (function, own tests)

**Tier B: de-export values (22)**. Used inside the package only.

- `@ifc-lite/renderer/gpu-tessellation`: `EQUIVALENCE_BBOX_REL_TOL`, `EQUIVALENCE_VOLUME_REL_TOL`, `GPU_VERTEX_BYTES`, `GPU_VERTEX_WORDS`, `MAX_GPU_ARB_HOLES`, `MAX_GPU_POLY_VERTS`, `MAX_MED_ARB_VERTS`, `MAX_PARAM_POLY_VERTS`, `MAX_SMALL_ARB_VERTS`, `MAX_SWEEP_HOLES`, `MAX_SWEEP_POLY_VERTS`, `MAX_TINY_ARB_VERTS`, `ParametricProfileKind`, `checkMeshEquivalence`, `classifyGpuEquivalence`, `ifcZUpToViewerYUp`, `isFastAnalyticKind`, `measurePackedGpuMesh`, `parametricExtrusionBudget`, `readbackBatchAsMeshData`
- `@ifc-lite/renderer/unbounded`: `UNBOUNDED_INSTANCE_STRIDE`, `UnboundedTileLayer`

### `@ifc-lite/sdk` 11.2.0

**Tier A: delete (5)**. No importer of the specifier outside `packages/sdk` names these.

- `@ifc-lite/sdk`: `FloorPlanOptions` (interface), `GraphicOverrideOptions` (interface), `MutationRecord` (interface), `SectionCutOptions` (interface), `SheetOptions` (interface)

**Tier B: de-export values (21)**. Used inside the package only.

- `@ifc-lite/sdk`: `BroadcastTransport`, `CostNamespace`, `DrawingNamespace`, `EventsNamespace`, `FilesNamespace`, `GeorefNamespace`, `IDSAuthoringDocument`, `IDSAuthoringNamespace`, `IncompleteCameraStateError`, `LensNamespace`, `ListNamespace`, `MissingSectionBoundsError`, `SandboxNamespace`, `ScheduleNamespace`, `SpacesNamespace`, `SpatialNamespace`, `StructuralNamespace`, `StyleNamespace`, `createEffectiveEntityCheck`, `createHeadlessMutateAdapter`, `dispatchToBackend`

### `@ifc-lite/clash` 3.2.4

**Tier A: delete (7)**. No importer of the specifier outside `packages/clash` names these.

- `@ifc-lite/clash/contact`: `ContactOptions` (interface), `minDistanceBetweenMeshes` (function, own tests)
- `@ifc-lite/clash/ifcx`: `IfcxAdapterOptions` (interface), `IfcxAdapterResult` (interface), `buildIfcxExclusions` (function)
- `@ifc-lite/clash/step`: `StepAdapterOptions` (interface, own tests), `StepAdapterResult` (interface)

**Tier B: de-export values (16)**. Used inside the package only.

- `@ifc-lite/clash`: `CLASH_RUN_DOCUMENT_DISPOSITION_VERSION`, `CLASH_RUN_DOCUMENT_SCHEMA_ID`, `CLASH_RUN_DOCUMENT_V2_SCHEMA_ID`, `CLASH_RUN_DOCUMENT_VERSION`, `TOUCHING_EPSILON`, `bareIfcGuid`, `clashRuleSetRevision`, `matchesExclusionRule`, `parseClashReviewKey`, `slotExclusionId`, `slotPairKey`
- `@ifc-lite/clash/contact`: `buildMeshBvh`, `clusterSharedFaces`, `minDistanceBetweenBvhs`, `narrowPhase`, `queryMeshCross`

### `@ifc-lite/ifcx` 4.8.1

**Tier A: delete (7)**. No importer of the specifier outside `packages/ifcx` names these.

- `@ifc-lite/ifcx`: `ArrayRestrictions` (interface), `BUILDING_ELEMENT_TYPES` (const), `DataType` (type), `EnumRestrictions` (interface), `ObjectRestrictions` (interface), `getDescendants` (function, own tests), `walkComposedFrames` (function, own tests)

**Tier B: de-export values (12)**. Used inside the package only.

- `@ifc-lite/ifcx`: `PROVENANCE_VERSION`, `SPATIAL_TYPES`, `applyTombstones`, `buildReachableAttributeIndex`, `collectIncomingEdgeNames`, `findRoots`, `findTraversalRoots`, `findTraversalSeeds`, `getFrameLineage`, `getNodeLineage`, `isQuantityProperty`, `isTombstoned`

### `@ifc-lite/server-client` 6.2.2

**Tier A: delete (12)**. No importer of the specifier outside `packages/server-client` names these.

- `@ifc-lite/server-client`: `ParquetStreamBatchEvent` (interface), `ParquetStreamCompleteEvent` (interface), `ParquetStreamErrorEvent` (interface), `ParquetStreamProgressEvent` (interface), `ParquetStreamStartEvent` (interface), `StreamBatchEvent` (interface), `StreamCompleteEvent` (interface), `StreamErrorEvent` (interface), `StreamProgressEvent` (interface), `StreamStartEvent` (interface), `SymbolicGridAxis` (interface), `SymbolicTruncation` (interface)

**Tier B: de-export values (6)**. Used inside the package only.

- `@ifc-lite/server-client`: `SharedShapeTracker`, `StreamShapeStore`, `decodeCrossBatch`, `decodeCrossBatchShapes`, `decodeParquetGeometryShapes`, `isParquetAvailable`

### `@ifc-lite/data` 7.2.0

**Tier A: delete (7)**. No importer of the specifier outside `packages/data` names these.

- `@ifc-lite/data`: `BUILDING_LIKE_SPATIAL_TYPE_ENUMS` (const), `EpsgKind` (type), `SPACE_LIKE_SPATIAL_TYPE_ENUMS` (const), `STOREY_LIKE_SPATIAL_TYPE_ENUMS` (const), `eagerSchemaTablesEvaluated` (function), `getEpsgCompoundComponents` (function, own tests), `lookupProj4` (function)

**Tier B: de-export values (4)**. Used inside the package only.

- `@ifc-lite/data`: `loadEpsgIndex`, `loadEpsgIndexByCode`, `relationshipEdgesFromColumns`, `textDecoderAcceptsSab`

### `@ifc-lite/cache` 3.9.0

**Tier B: de-export values (9)**. Used inside the package only.

- `@ifc-lite/cache`: `ArrayArena`, `HEADER_SIZE`, `HEAD_TAIL_BYTES`, `INTERIOR_WINDOWS`, `INTERIOR_WINDOW_BYTES`, `MAGIC`, `SECTION_ENTRY_SIZE`, `extractGLBMapping`, `groupMeshesIntoChunks`

### `@ifc-lite/codegen` 1.21.2

**Tier A: delete (3)**. No importer of the specifier outside `packages/codegen` names these.

- `@ifc-lite/codegen`: `generateAll` (function, own tests), `generateTypeIdMap` (function), `writeGeneratedFiles` (function)

**Tier B: de-export values (5)**. Used inside the package only.

- `@ifc-lite/codegen`: `crc32`, `findCollisions`, `generateFromFile`, `generateFromSchema`, `getAllAttributes`

### `@ifc-lite/mutations` 4.2.3

**Tier A: delete (1)**. No importer of the specifier outside `packages/mutations` names these.

- `@ifc-lite/mutations`: `EffectiveChangeKind` (type)

**Tier B: de-export values (4)**. Used inside the package only.

- `@ifc-lite/mutations`: `MutationGuardError`, `attributeKey`, `deriveEntityIdentity`, `generateMutationId`

### `@ifc-lite/wasm` 16.0.0

**Tier A: delete (5)**. No importer of the specifier outside `packages/wasm` names these.

- `@ifc-lite/wasm/geoparquet`: `GeoParquetExportJs` (interface)
- `@ifc-lite/wasm/ifcx-param`: `IfcxParamBakedChild` (interface), `IfcxParamSliceResult` (type)
- `@ifc-lite/wasm/retained`: `RetainedEngine` (type)
- `@ifc-lite/wasm/rhino`: `CityJsonExportJs` (interface)

### `@ifc-lite/export` 7.2.0

**Tier B: de-export values (3)**. Used inside the package only.

- `@ifc-lite/export`: `classifyEntityTypeConversion`, `csvCellOf`, `stripNodePathPrefix`

### `@ifc-lite/query` 2.5.8

**Tier A: delete (1)**. No importer of the specifier outside `packages/query` names these.

- `@ifc-lite/query`: `QueryInterface` (class, own tests)

**Tier B: de-export values (1)**. Used inside the package only.

- `@ifc-lite/query`: `DuckDBIntegration`

### `@ifc-lite/sandbox` 4.1.0

**Tier B: de-export values (2)**. Used inside the package only.

- `@ifc-lite/sandbox/schema`: `buildSchemaNamespaces`, `disposeSchemaNamespaceSession`

### `@ifc-lite/bcf` 6.2.0

**Tier A: delete (1)**. No importer of the specifier outside `packages/bcf` names these.

- `@ifc-lite/bcf`: `BCFOverlayProjection` (interface)

### `@ifc-lite/ids` 4.0.10

**Tier A: delete (1)**. No importer of the specifier outside `packages/ids` names these.

- `@ifc-lite/ids`: `generatePatternExamples` (function, own tests)

## Sign-off and execution

1. A maintainer marks each package: `delete A`, `de-export B`, `keep`, or `defer` (for example where an external consumer is known).
2. Each accepted package becomes one PR (at most 1,500 changed lines) that edits `scripts/api-surface.json` with `pnpm api-surface:update`, adds a changeset with the bump above, and notes the deprecation window if the maintainers want one.
3. Tier B de-exports for a package ride in the same PR as its Tier A deletions so each package takes a single bump.
4. Before any `>=1.0` removal, run a published-consumer check (npm dependents of the package) in addition to this in-repo scan.

## Reproducing the scan

The scan reads `git ls-files` and `scripts/api-surface.json` and writes one JSON row per symbol (`key`, `name`, `kind`, `code`/`test`/`doc` consumer counts, `own`, `ownDoc`, `ownTest`). The script is reproduced here so the numbers can be re-derived; run it from the repository root after `pnpm build`, then group the rows into tiers as defined above.

<details><summary>api_usage.py</summary>

```python
import json, re, subprocess, os, sys, collections
root=os.getcwd()
snap=json.load(open('scripts/api-surface.json'))
files=subprocess.check_output(['git','ls-files'],text=True).split('\n')
CODE=('.ts','.tsx','.js','.jsx','.mjs','.cjs','.mts','.cts','.svelte','.vue','.html')
DOC=('.md','.mdx','.txt')
skip=re.compile(r'(^|/)(CHANGELOG\.md|pnpm-lock\.yaml|api-surface\.json|rust-api-surface\.json)$|^\.changeset/|^licenses/|^legal/|third_party|THIRD_PARTY')
# package name -> dir
pkgdir={}
for f in files:
    m=re.match(r'^((?:packages|apps|examples)/[^/]+)/package\.json$',f)
    if m:
        try: j=json.load(open(f)); pkgdir[j['name']]=(m.group(1),j.get('version','0.0.0'),j.get('private',False))
        except Exception: pass
tok=re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*')
spec_re=re.compile(r'@ifc-lite/[a-z0-9\-]+(?:/[A-Za-z0-9_\-./]+)?')
# index: file -> (specifiers set, tokens set) only for files that mention @ifc-lite/
idx={}
for f in files:
    if not f or skip.search(f): continue
    if not (f.endswith(CODE) or f.endswith(DOC)): continue
    try:
        if os.path.getsize(f)>2_000_000: continue
        t=open(f,encoding='utf8',errors='ignore').read()
    except Exception: continue
    if '@ifc-lite/' not in t: continue
    specs=set(s.rstrip('./') for s in spec_re.findall(t))
    idx[f]=(specs,set(tok.findall(t)))
# package-own token occurrences (non-test src) for internal-use hint
def own_src_files(d):
    return [f for f in files if f.startswith(d+'/src/') and f.endswith(CODE) and not re.search(r'\.(test|spec)\.',f)]
own_cache={}
def own_counts(d):
    if d in own_cache: return own_cache[d]
    c=collections.Counter()
    for f in own_src_files(d):
        try: t=open(f,encoding='utf8',errors='ignore').read()
        except Exception: continue
        for w in tok.findall(t): c[w]+=1
    own_cache[d]=c; return c
own_doc_cache={}
def own_extra(d):
    if d in own_doc_cache: return own_doc_cache[d]
    docs=set(); tests=set()
    for f in files:
        if not f.startswith(d+'/') or skip.search(f): continue
        isdoc=f.endswith(DOC); istest=bool(re.search(r'\.(test|spec)\.|/tests?/|/__tests__/',f)) and f.endswith(CODE)
        if not (isdoc or istest): continue
        try: t=open(f,encoding='utf8',errors='ignore').read()
        except Exception: continue
        (docs if isdoc else tests).update(tok.findall(t))
    own_doc_cache[d]=(docs,tests); return own_doc_cache[d]
def kind_class(f,d):
    if f.endswith(DOC): return 'doc'
    if re.search(r'(\.|/)(test|spec|e2e)(\.|/)|/tests?/|/__tests__/|/test-utils/|fixtures?/',f): return 'test'
    return 'code'
out=[]
for key,syms in snap.items():
    m=re.match(r'^(@ifc-lite/[a-z0-9\-]+)(/.*)?$',key)
    if not m: continue
    pkg=m.group(1)
    if pkg not in pkgdir: continue
    d,ver,priv=pkgdir[pkg]
    # consumers: files outside d that import this exact specifier (or, for the root key, the package root)
    cons=[f for f,(sp,_) in idx.items() if key in sp and not f.startswith(d+'/')]
    # also: files that import the package root namespace... root specifier only
    oc=own_counts(d)
    odocs,otests=own_extra(d)
    for entry in syms:
        name,_,kind=entry.partition(': ')
        used={'code':[], 'test':[], 'doc':[]}
        for f in cons:
            if name in idx[f][1]:
                used[kind_class(f,d)].append(f)
        out.append(dict(key=key,pkg=pkg,dir=d,ver=ver,name=name,kind=kind,
            code=len(used['code']),test=len(used['test']),doc=len(used['doc']),
            codeFiles=used['code'][:3],testFiles=used['test'][:3],docFiles=used['doc'][:3],
            own=oc.get(name,0), ownDoc=name in odocs, ownTest=name in otests, nconsumers=len(cons)))
json.dump(out,open(sys.argv[1],'w'))
print(len(out),'symbols',len(snap),'entries',len(idx),'indexed files')
```

</details>
