/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Source-owned type groups emitted into the sandbox scripting declarations. */
export const BIM_DERIVED_TYPE_GROUPS = [
  {
    title: 'STEP export options', namespace: 'BimExport',
    sources: ['packages/data/src/file-schema-identifier.ts', 'packages/sdk/src/namespaces/export.ts'],
    roots: ['ExportStepOptions'],
    // The script bridge passes options as JSON, which drops a callback (#15019).
    omit: { ExportStepOptions: ['onWarnings'] },
  },
  {
    title: 'Script result surface types', namespace: 'BimUi',
    sources: [
      'packages/sandbox/src/bridge-ui.ts', 'packages/a2ui/src/builders.ts',
      'packages/a2ui/src/query.ts', 'packages/a2ui/src/policy.ts', 'packages/sdk/src/types.ts',
    ],
    roots: ['ScriptUiSurface'],
  },
  {
    title: 'Generic group lifecycle types', namespace: 'BimGroup',
    sources: ['packages/sdk/src/store-group-types.ts', 'packages/sdk/src/types.ts',
      'packages/create/src/in-store/group.ts', 'packages/create/src/in-store/group-graph.ts'],
    roots: ['GroupStoreIdentity', 'GroupStoreSnapshot', 'GroupStoreCreateParams', 'GroupStorePatch'],
  },
  {
    title: 'Modelling operation types', namespace: 'BimCreate',
    sources: [
      'packages/create/src/in-store/wall-join.ts', 'packages/create/src/in-store/wall-join-apply.ts',
      'packages/create/src/in-store/column.ts', 'packages/create/src/in-store/beam.ts',
      'packages/create/src/in-store/align-boxes.ts',
      'packages/create/src/in-store/element-mirror.ts', 'packages/create/src/in-store/classification.ts',
      'packages/create/src/in-store/member.ts', 'packages/create/src/in-store/profile.ts',
      'packages/create/src/in-store/storey/storey-model.ts', 'packages/create/src/in-store/storey/storey-add.ts',
      'packages/create/src/in-store/storey/storey-level-plan.ts', 'packages/create/src/in-store/storey/storey-placement.ts',
      'packages/create/src/in-store/storey/storey-validation.ts', 'packages/create/src/in-store/storey/storey-dependents.ts',
      'packages/create/src/in-store/storey/storey-delete.ts', 'packages/create/src/in-store/storey/storey-suggest.ts',
      'packages/create/src/in-store/storey/storey-delete-bindings.ts',
      'packages/create/src/in-store/host-geometry-frame.ts',
      'packages/create/src/in-store/storey/storey-attached.ts', 'packages/create/src/in-store/railing-stair-refit.ts',
    ],
    roots: [
      'AlignMode', 'WallJoinApplyOptions', 'WallJoinOptions', 'MirrorElementsParams', 'ClassificationInStoreParams',
      'ColumnInStoreParams', 'ProfiledColumnInStoreParams',
      'BeamInStoreParams', 'ProfiledBeamInStoreParams',
      'MemberInStoreParams', 'ProfiledMemberInStoreParams',
      'StoreySummary', 'StoreySuggestion', 'AddStoreyParams', 'StoreyLevelEdit', 'StoreyLevelPlan',
      'StoreyDeleteMode', 'StoreyDeletePlan',
    ],
  },
  {
    title: 'IDS validation report types', namespace: 'BimIds',
    sources: [
      'packages/ids/src/document-types.ts', 'packages/ids/src/types.ts', 'packages/ids/src/report-types.ts',
      'packages/ids/src/constraint-types.ts', 'packages/ids/src/preview/types.ts',
    ],
    // Facet inheritance clauses are not discovered as type references.
    roots: ['IDSValidationReport', 'IDS11FacetInstructions', 'IDS11FacetUri'],
  },
  {
    title: 'Clash engine types', namespace: 'BimClash',
    sources: ['packages/clash/src/types.ts', 'packages/clash/src/disciplines.ts', 'packages/spatial/src/aabb.ts'],
    roots: ['ClashResult', 'ClashGroup', 'ClashRule', 'ClashRulePreset'],
  },
  {
    title: 'Cost SDK types', namespace: 'BimCost',
    sources: [
      'packages/sdk/src/cost-types.ts', 'packages/sdk/src/types.ts',
      'packages/create/src/types-cost.ts',
    ],
    roots: [
      'CostGraphData', 'CostScheduleData', 'CostItemData', 'CostValueData',
      'CostEvaluationOptions', 'CostEvaluationData', 'CostScheduleParams',
      'CostItemParams', 'CostValueParams', 'CostQuantityParams',
    ],
  },
  {
    title: 'SDK relationship types', namespace: 'BimSdk',
    sources: ['packages/sdk/src/types.ts'],
    roots: ['EntityRelationshipsData', 'ProjectUnitsData'],
  },
  {
    title: 'Bounded semantic rule evaluation types', namespace: 'BimSemantic',
    sources: ['packages/sandbox/src/semantic-rules.ts'],
    roots: ['SemanticRuleRequest', 'SemanticRuleResult'],
  },
];
