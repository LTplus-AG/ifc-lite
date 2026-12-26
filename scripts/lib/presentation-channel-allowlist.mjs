/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The DATA half of `scripts/check-isolate-expansion-routing.mjs` (#3338): which
 * store actions are policed, which files are known channels, and the reason
 * recorded against each exemption.
 *
 * Split out of the gate when widening it from the two isolation actions to
 * hide/show/colour tripled the allowlist prose and pushed the single file past
 * its module-size budget. The LOGIC lives in presentation-channel-call-sites.mjs
 * (how a call site is judged routed) and presentation-channel-classify.mjs (how
 * a file is classified against these lists); this file keeps the JUDGEMENTS
 * (which call sites are fine, and why) -- the half a reviewer actually has to
 * read and check, and the half that grows every time a channel is added.
 */

/**
 * Every store action this gate polices, and which channel kind it actuates.
 *
 * Isolation was the whole list until #3338 routed the SIBLING channels. That
 * was the wrong boundary and the gate's own history says so: it watched
 * `isolateEntities` alone until a channel dodged it for free by picking
 * `setIsolatedEntities` (`useEmbedUrlParams.ts`). `hideEntities`,
 * `showEntities` and `updateMeshColors` are the same trap one step further
 * out -- all three write ids the renderer matches against MESH ids, so a
 * geometry-less `IfcElementAssembly` id in any of them is a silent no-op
 * (`hiddenEntities` never matches; a colour lands on nothing), and a NEW file
 * that hides or colours raw user-picked ids was previously invisible here.
 *
 * `setPendingColorUpdates` -- the OTHER colour actuator, used by the lens,
 * IDS, clash, schedule-overlay and SDK channels -- is deliberately NOT in
 * this list yet. It has 31 call sites across 14 files, most of them
 * ownership/restore sequences in subsystems this gate's author has not
 * audited, and adding it without that audit would mean 14 allowlist entries
 * whose reasons are guesses. Stating the gap with its measured size, rather
 * than either silently omitting it or papering it with invented
 * justifications: a channel that actuates colour through
 * `setPendingColorUpdates` can still be added without this gate seeing it.
 */
export const POLICED_ACTIONS = [
  { name: 'isolateEntities', kind: 'isolation' },
  { name: 'setIsolatedEntities', kind: 'isolation' },
  { name: 'hideEntities', kind: 'visibility' },
  { name: 'showEntities', kind: 'visibility' },
  { name: 'updateMeshColors', kind: 'colour' },
];

/**
 * Channels that MUST show a `ROUTING_MARKERS` call in the same file. Paths
 * are repo-relative, forward-slashed.
 */
export const REQUIRES_ROUTING_MARKER = new Set([
  // Assistant scene actions (#6907): hide routes its targets through resolvePresentationIds.
  'apps/viewer/src/lib/actions/scene-apply.ts',
  'apps/viewer/src/components/viewer/LensPanel.tsx',
  // LensPanel's rule isolate moved into the shared native lens controls (#10525 follow-up); it still
  // routes its rule matches through resolvePresentationIds.
  'apps/viewer/src/lib/lens/native-controls.ts',
  // Site context card (#10481): shows/hides the model's own building among the neighbours.
  'apps/viewer/src/components/viewer/properties/SiteContextCard.tsx',
  // Hiding one surroundings building and bringing it back; the restore is exempt in EXEMPT_ACTIONS.
  'apps/viewer/src/lib/site-context/building-visibility.ts',
  'apps/viewer/src/components/viewer/PropertiesPanel.tsx',
  'apps/viewer/src/components/viewer/SearchModal.filter.tsx',
  'apps/viewer-embed/src/bridge/commands.ts',
  // A SEVENTH channel found by widening CALL_PATTERN to setIsolatedEntities
  // (a real bug, not hypothetical): `?isolate=` named a geometry-less
  // assembly and blanked the viewport, because this hook calls the
  // ASSIGNING `setIsolatedEntities`, never `isolateEntities` -- invisible to
  // every earlier version of this gate.
  'apps/viewer-embed/src/components/useEmbedUrlParams.ts',
  // Audited alongside the seventh channel (all five other setIsolatedEntities
  // callers, per the review that found #useEmbedUrlParams.ts): a BCF
  // viewpoint's visible-component exceptions can name whatever the
  // AUTHORING tool recorded, not guaranteed geometry-bearing in this
  // renderer.
  'apps/viewer/src/hooks/useBCF.ts',
  // The viewpoint apply moved out of useBCF.ts into this shared native service (#10525 follow-up),
  // with the same routing of visible-component exceptions.
  'apps/viewer/src/hooks/bcf/apply-viewpoint.ts',
  // The validation row-focus isolate (`installFocusIsolation`) and set-level
  // isolate (`installSetIsolation`, the failed/passed/involved buttons),
  // shared by IDS and rule-set reports since #5138 split them out of
  // `useIDS.ts`: both isolate ids an applicability filter matched, which can
  // be any IFC class, including a geometry-less assembly -- the same shape
  // as LensPanel/SearchModal.filter's rule-matched ids.
  'apps/viewer/src/hooks/validation/useValidationIsolation.ts',
  // The SDK/MCP isolate() channel: #3382 landed the routing fix and #3338
  // moved its union policy into the shared `resolvePresentationIds`, so this
  // now genuinely routes and belongs here instead of NO_MARKER_REQUIRED.
  'apps/viewer/src/sdk/adapters/visibility-adapter.ts',
  // The charts panel's bucket → 3D presentation (`presentChartIds`): a bucket
  // is whatever the dimension grouped, which can include a geometry-less
  // assembly, so the ids route through `resolvePresentationIds` (#3944).
  'apps/viewer/src/components/viewer/charts/useChart3DLink.ts',
]);

/**
 * Channels that call `isolateEntities(` but are not required to show a
 * `ROUTING_MARKERS` call, each with a reason a reviewer can check.
 */
export const NO_MARKER_REQUIRED = new Map([
  [
    'apps/viewer/src/lib/actions/scene-restore.ts',
    'Assistant scene-action restore (#6907): showEntities releases exactly the ids applySceneActions ' +
    'recorded in application.hide.added, which were already expanded through resolvePresentationIds at ' +
    'apply time. Expanding again here could reveal elements the apply never hid (an ownership ledger, ' +
    'like the lens hide/show pair).',
  ],
  [
    // The lens hidden-id sync moved from LensPanel.tsx (#5877) to useLens.ts, then its apply step moved
    // here (#10525 follow-up); the known gap moved with it.
    'apps/viewer/src/lib/lens/native-lens.ts',
    'KNOWN GAP, tracked on #3338: showEntities/hideEntities apply the ' +
    'planLensHiddenSync delta of the lens ownership ledger, whose ids are lens rule matches and can ' +
    'name a geometry-less assembly. Expanding one half of the hide/show ledger without the other ' +
    'corrupts it; routing both is a behaviour change that needs its own test.',
  ],
  [
    // Visibility/isolation actions moved from HierarchyPanel.tsx into useHierarchyActions.ts (#13380).
    'apps/viewer/src/components/viewer/hierarchy/useHierarchyActions.ts',
    "isolates ids from getNodeElements()/node.globalIds, which treeDataBuilder.ts already " +
    'resolved to geometry-bearing members at tree-build time via hasAggregatedGeometry / ' +
    'collectAggregatedDescendants (issue #1133) -- a different, non-renderer-dependent path ' +
    'to the same correctness property, not a raw ref. The same getNodeElements() ids drive this ' +
    "file's hideEntities/showEntities visibility toggle, so they are covered by the same " +
    'argument.',
  ],
  [
    // The grid-aware hidden set and Show shared by the hierarchy rows and the Properties header (#14108).
    'apps/viewer/src/components/viewer/hierarchy/useEffectiveHidden.ts',
    'showIds receives either useHierarchyActions getNodeElements() ids (covered by that entry) or the ' +
    'Properties header\'s selected grid/axis id. gridShowPlan only ever adds an IfcGrid or its own ' +
    'IfcGridAxis ids to show, and hides only sibling axes of a grid the user did not ask for, so every ' +
    'id it hides or shows is a grid or axis by construction, never an assembly needing expansion.',
  ],
  [
    'apps/viewer/src/hooks/useClash.ts',
    'installClashIsolation only ever receives a clash PAIR\'s element refs (clash.a.ref / ' +
    'clash.b.ref), and clash detection tests actual mesh triangles for intersection -- an ' +
    'element without geometry can never appear in a clash result, so these ids are always ' +
    'geometry-bearing by construction, not a raw user pick that needs expansion.',
  ],
  [
    'apps/viewer/src/components/viewer/anonymized-export/usePreviewIsolation.ts',
    "the 3D preview's contract is to MIRROR the export's `includedIds` exactly, not to isolate " +
    'what a user picked -- a geometry-less container in that set draws nothing because the export ' +
    'genuinely contains no geometry for it, which is the truth the preview is there to show. ' +
    "Expanding it would be inert under the shipped defaults (`related-entities.ts` walks " +
    "`IfcRelAggregates` 'both', so an included container's renderable parts are already in the " +
    'set) and actively wrong when the user turns that walk off or unchecks a part: the preview ' +
    'would then show geometry the exported file does not contain.',
  ],
  [
    'apps/viewer/src/lib/tours/tours/ids.ts',
    'the tour cleanup only ever calls setIsolatedEntities(null) to release an isolation the ' +
    'tour installed elsewhere -- null clears the channel and has nothing to expand, and this ' +
    'file never installs a non-null set of its own.',
  ],
  [
    // #5852 collapsed the five historical per-surface "Hide selection" call
    // sites (palette command, retired MainToolbar, Elements ribbon tab, Del /
    // Backspace / Space keys and mobile overflow menu) into this one
    // module, and closed the mobile KNOWN GAP they recorded: mobile used to
    // hide only the singular selectedEntityId.
    'apps/viewer/src/store/hideSelection.ts',
    'hideSelectionFromStore hides THE CURRENT SELECTION (state.selectedEntityIds, falling back to selectedEntityId), not a raw entity pick. Selecting a geometry-less assembly already puts its renderable parts in that set: useSelectAssembly.ts does setSelectedEntityIds([...renderableParts, globalId]) after routing through cameraCallbacks.resolveHighlightIds, and SearchModal.text/HierarchyPanel do the same, so the ids arriving here are post-expansion. Expanding again would be a no-op at best. Every current surface\'s Hide (keyboard, ribbon, palette, mobile, context menu) calls this one function.',
  ],
  [
    'apps/viewer/src/components/viewer/schedule/useOverlayCompositor.ts',
    'A two-sided OWNERSHIP LEDGER, not a user pick: it hides the ids the composed schedule ' +
    'overlay layers ask for, records per id whether the user was already hiding it, and shows ' +
    'back exactly the ids it hid. Both halves must name the same set or the ledger stops ' +
    'matching and teardown unhides something the user hid; expanding one side and not the other ' +
    'is precisely how that breaks. The ids come from schedule task element sets, not from a ' +
    'raw ref a user clicked.',
  ],
  [
    'apps/viewer/src/hooks/useCompareOverlay.ts',
    'The same two-sided ownership ledger as the schedule overlay compositor above ' +
    '(reconcileHidden / restoreOwnedHidden), over compare-diff element sets rather than a user ' +
    'pick. Its showEntities calls release ids this module itself hid, so they must name that ' +
    'exact set.',
  ],
  [
    'apps/viewer/src/components/viewer/useGeometryStreaming.ts',
    'NAME COLLISION, not a channel: the only match is scene.updateMeshColors(...), a method on ' +
    "the RENDERER's scene object that uploads a colour buffer to the GPU, not the viewer store " +
    'action of the same name. It takes a device and a pipeline as its second and third ' +
    'arguments, which the store action does not have.',
  ],
  [
    'apps/viewer/src/hooks/ingest/geometryStreamState.ts',
    'Applies cumulativeColorUpdates accumulated DURING parsing/streaming -- colours the loader ' +
    'computed per mesh as the meshes themselves arrived, keyed by ids that by construction own a ' +
    'mesh. Nothing here originates from an entity a user or a host script named.',
  ],
  [
    'apps/viewer/src/hooks/ingest/modelDataWriters.ts',
    'Hands the colours that geometryStreamState.ts collects while a file is loading to the model ' +
    'that is loaded (#14847). It is the same write as in the entry above, bound to one model, and ' +
    'geometryStreamState.ts is its only caller. No id comes from a user or a host script.',
  ],
  [
    'apps/viewer/src/hooks/ingest/initialHiddenState.ts',
    'Hides what a loaded source file itself marks hidden (a Rhino .3dm object, or a layer that ' +
    'is off), once, right after the model is registered. The importer builds the list: every ' +
    'hidden object by its own id, plus the hidden layer rows. No id comes from a user or a host ' +
    'script, and each member of a hidden layer is already in the list, so there is nothing for ' +
    'the resolver to expand.',
  ],
  [
    'apps/viewer/src/store/slices/mutation-mesh-stash.ts',
    'Hides the mesh of the ONE entity a delete-entity mutation just removed, by the express id ' +
    'that was deleted. Expanding it to an aggregated subtree would hide parts the mutation did ' +
    'not delete, and the undo branch shows back the same single id, so the two halves must ' +
    'agree.',
  ],
  [
    'apps/viewer/src/store/slices/collabSlice.ts',
    "The peer-delete handler: hides the single entity a collaborator's onEntityDelete event " +
    'names. Same reasoning as deletion completion above -- the parts of a deleted assembly were not ' +
    'themselves deleted, so expanding would hide geometry that is still in the model.',
  ],
  [
    'apps/viewer/src/store/slices/visibilitySlice.ts',
    'this IS the definition site of both isolateEntities and setIsolatedEntities (the actions ' +
    'this gate polices, not a caller of them) -- the only textual match is a doc comment ' +
    'describing another channel\'s restore sequence ("... went setIsolatedEntities(null) ..."), ' +
    'and the file itself never installs a raw id set into a resolver-dependent channel.',
  ],
]);

/**
 * MIXED files: listed in `REQUIRES_ROUTING_MARKER` for one channel kind while
 * a DIFFERENT policed action in the same file legitimately does not route, or
 * is a known-unrouted gap being tracked rather than silently passed. Keyed by
 * path, then by action name, each with its own reason.
 *
 * This exists because routing is now checked PER CALL SITE (see
 * `unroutedCallSites`): a file-level "this file is fine" verdict cannot say
 * "the isolate here is routed but the hide is not", and that is exactly the
 * state `LensPanel.tsx` is in.
 */
export const EXEMPT_ACTIONS = new Map([
  ['apps/viewer/src/lib/site-context/building-visibility.ts', new Map([
    ['showEntities',
      'Restore of hidden surroundings buildings: showEntities releases exactly the ids hideContextBuilding ' +
      'recorded when it hid one picked building, and only while they are still hidden. Expanding here could ' +
      'reveal elements the user hid another way (an ownership ledger, like scene-restore.ts).'],
  ])],
]);

/** Anti-vacuity floor: fewer total call sites than this means the detection
 *  regex broke (renamed action, moved directory), not that channels vanished.
 *  Raised from 6 to 13 when `SET_ISOLATED_CALL_PATTERN` widened the scan to
 *  `setIsolatedEntities` (seven new real candidates: the seventh channel
 *  itself plus the six audited direct callers) -- the real tree scans clean
 *  at 13 as of this change; lower it only after confirming channels were
 *  deliberately removed, never just because the count dropped.
 *  Raised from 12 to 23 when `POLICED_ACTIONS` widened the scan from the two
 *  isolation actions to `hideEntities`, `showEntities` and `updateMeshColors`
 *  as well: eleven new candidate files, every one of them a real hide/colour
 *  call site that this gate could not see before (listed individually in
 *  `NO_MARKER_REQUIRED` below, two of them as tracked gaps rather than
 *  justifications).
 *  Previously lowered from 13 to 12 when `classifyFile` started scanning
 *  `stripCommentsAndStrings(content)` instead of raw source: this floor's OWN
 *  NO_MARKER_REQUIRED entry for `visibilitySlice.ts` already documented that
 *  "the only textual match is a doc comment" there (a `setIsolatedEntities(
 *  null)` mention describing a DIFFERENT channel's restore sequence, not a
 *  call in this file). Stripping comments correctly removes that false
 *  candidate rather than a real channel disappearing -- confirmed by rereading
 *  the file, not by the count alone. */
// #4832 deliberately moved chart/clash/IDS presentation installs to atomic
// store writes so the shared visibility channel and its producer ownership
// revision cannot be observed out of sync. Two previously counted action
// call-site files therefore no longer call a policed action; the audited tree
// now has 22 real candidate channel files.
// #5852 then folded five "Hide selection" call-site files (the palette
// command table, retired MainToolbar, Elements ribbon tab,
// useKeyboardShortcuts and MobileToolbar) into one, store/hideSelection.ts:
// channels consolidated, not lost. The surviving callers use
// hideSelectionFromStore; none calls a policed action itself.
// 22 - 5 + 1 = 18 real candidate channel files.
export const CANDIDATE_FLOOR = 18;
