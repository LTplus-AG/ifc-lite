/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * AUTO-GENERATED — do not edit by hand.
 * Run: pnpm generate:bim-globals
 *
 * Type declarations for the sandbox `bim` global.
 * Generated from NAMESPACE_SCHEMAS in bridge-schema.ts.
 */

// ── Entity types ────────────────────────────────────────────────────────

/**
 * An entity as the sandbox hands it to a script.
 *
 * Every attribute is present under BOTH spellings and both always carry the
 * same value. **PascalCase is canonical** — it is the EXPRESS attribute name
 * for `GlobalId`, `Name`, `Description` and `ObjectType`, and it is what the
 * built-in templates use. Prefer it in new scripts. The camelCase half is
 * kept for compatibility with existing saved scripts and is not going away
 * without a major (#2422).
 *
 * `ref` and `type`/`Type` have no EXPRESS counterpart: `Type` is the entity's
 * IFC class name, not an attribute. For the IfcTypeObject behind an
 * occurrence use `bim.query.typeProperties(entity)`.
 */
interface BimEntity {
  ref: { modelId: string; expressId: number };
  name: string; Name: string;
  type: string; Type: string;
  globalId: string; GlobalId: string;
  description: string; Description: string;
  objectType: string; ObjectType: string;
}

interface BimPropertySet {
  name: string;
  properties: Array<{ name: string; value: string | number | boolean | null }>;
}

interface BimQuantitySet {
  name: string;
  quantities: Array<{
    name: string;
    value: number | null;
    type?: number;
    explicitUnit?: string;
    explicitUnitSiScale?: number;
    explicitUnitUnresolved?: true;
  }>;
}

interface BimAttribute {
  name: string;
  value: string;
}

interface BimClassification {
  system?: string;
  identification?: string;
  name?: string;
  location?: string;
  description?: string;
  path?: string[];
}

interface BimMaterialLayer {
  materialName?: string;
  thickness?: number;
  isVentilated?: boolean;
  name?: string;
  category?: string;
}

interface BimMaterialProfile {
  materialName?: string;
  name?: string;
  category?: string;
}

interface BimMaterialConstituent {
  materialName?: string;
  name?: string;
  fraction?: number;
  category?: string;
}

interface BimMaterial {
  type: 'Material' | 'MaterialLayerSet' | 'MaterialProfileSet' | 'MaterialConstituentSet' | 'MaterialList';
  name?: string;
  description?: string;
  layers?: BimMaterialLayer[];
  profiles?: BimMaterialProfile[];
  constituents?: BimMaterialConstituent[];
  materials?: string[];
}

interface BimTypeProperties {
  typeName: string;
  typeId: number;
  properties: BimPropertySet[];
}

interface BimDocument {
  name?: string;
  description?: string;
  location?: string;
  identification?: string;
  purpose?: string;
  intendedUse?: string;
  revision?: string;
  confidentiality?: string;
}

type BimRelationships = BimSdk.EntityRelationshipsData;

interface BimModelInfo {
  id: string;
  name: string;
  schemaVersion: string;
  entityCount: number;
  fileSize: number;
}

interface BimFileAttachment {
  name: string;
  type: string;
  size: number;
  rowCount?: number;
  columns?: string[];
  hasTextContent: boolean;
}

// ── STEP export options ───────────────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/data/src/file-schema-identifier.ts
//   packages/sdk/src/namespaces/export.ts
// Left out, as a script cannot use it: ExportStepOptions.onWarnings

declare namespace BimExport {
  export interface ExportStepOptions {
    schema?: StepTargetIdentifier;
    filename?: string;
    includeMutations?: boolean;
    visibleOnly?: boolean;
  }

  /** Common literal targets or a normalized identifier returned by validateStepTargetSchema. */
  export type StepTargetIdentifier<Family extends StepTargetSchemaFamily = StepTargetSchemaFamily> =
    Family extends 'IFC5'
      ? 'IFC5'
      : ValidatedStepIdentifier<Family> | `${Family extends 'IFC4' ? 'IFC4' | 'IFC4X1' | 'IFC4X2' : Family}${StepRevisionSuffix}`;

  /** Canonical STEP export target schema family. */
  export type StepTargetSchemaFamily = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

  type ValidatedStepIdentifier<Family extends StepTargetSchemaFamily> = string & {
    readonly __validatedStepFamily: Family;
  };

  type StepRevisionSuffix = '' | `_${StepRevision}` | `_${StepRevision}${StepDigit}` | `_${StepRevision}_${StepRevision}`;

  type StepRevision = `${'ADD' | 'TC' | 'RC'}${StepDigit}`;

  type StepDigit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
}

// ── Script result surface types ───────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/sandbox/src/bridge-ui.ts
//   packages/a2ui/src/builders.ts
//   packages/a2ui/src/query.ts
//   packages/a2ui/src/policy.ts
//   packages/sdk/src/types.ts

declare namespace BimUi {
  export type ScriptUiSurface = Omit<SurfaceSpec, 'surfaceId' | 'sections'> & { sections: ScriptUiSection[] };

  export interface SurfaceSpec {
    surfaceId: string;
    title?: string;
    sections: SectionSpec[];
    /** Wrap in a Card (default true). */
    card?: boolean;
  }

  export type ScriptUiSection =
    | Exclude<SectionSpec, { kind: 'table' | 'chart' | 'legend' | 'entity' | 'list' | 'actions' }>
    | (Omit<SectionOf<'table'>, 'rows'> & { rows?: ScriptUiRow[] })
    | (Omit<SectionOf<'chart'>, 'data'> & {
        data?: (Omit<NonNullable<SectionOf<'chart'>['data']>[number], 'refs'> & { refs?: ScriptUiRef[] })[];
      })
    | (Omit<SectionOf<'legend'>, 'data'> & {
        data?: (Omit<NonNullable<SectionOf<'legend'>['data']>[number], 'refs'> & { refs?: ScriptUiRef[] })[];
      })
    | (Omit<SectionOf<'entity'>, 'entity'> & { entity: ScriptUiRef })
    | (Omit<SectionOf<'list'>, 'refs'> & { refs?: ScriptUiRef[] })
    | (Omit<SectionOf<'actions'>, 'refs'> & { refs?: ScriptUiRef[] });

  export type SectionSpec =
    | { kind: 'text'; text: string; variant?: 'body' | 'caption' }
    | { kind: 'callout'; text: string; tone?: Tone; title?: string }
    | { kind: 'stats'; items: StatSpec[] }
    | { kind: 'table'; columns: ColumnSpec[]; rows?: RowSpec[]; query?: IfcQuerySpec; title?: string; groupBy?: string; sort?: { path: string; dir?: 'asc' | 'desc' }; maxRows?: number }
    | { kind: 'list'; refs?: string[]; query?: IfcQuerySpec; title?: string; label?: string }
    | { kind: 'chart'; groupBy: string; data?: ChartDatum[]; query?: IfcQuerySpec; chart?: 'bar' | 'pie'; aggregate?: 'count' | 'sum'; path?: string; title?: string }
    | { kind: 'legend'; by: string; data?: Array<{ label: string; color: string; refs?: string[] }>; query?: IfcQuerySpec; title?: string; apply?: 'manual' | 'onShow' }
    | { kind: 'actions'; actions: ViewerAction[]; refs?: string[]; query?: IfcQuerySpec; color?: string; followUps?: { label: string; prompt: string }[] }
    | { kind: 'entity'; entity: string; sections?: string[] };

  type SectionOf<Kind extends SectionSpec['kind']> = Extract<SectionSpec, { kind: Kind }>;

  export type ScriptUiRow = (Record<string, unknown> & { ref?: ScriptUiRef }) | { ref: ScriptUiRef };

  export type ScriptUiRef = string | EntityRef;

  export type Tone = 'neutral' | 'info' | 'success' | 'warn' | 'error';

  export interface StatSpec {
    label: string;
    value?: number;
    query?: IfcQuerySpec;
    aggregate?: 'count' | 'sum' | 'avg' | 'min' | 'max';
    path?: string;
    unit?: string;
    tone?: Tone;
  }

  export interface ColumnSpec {
    path: string;
    label?: string;
  }

  /** A script row: `ref` ("modelId:expressId") plus one value per column path. */
  export type RowSpec = { ref?: string } & Record<string, unknown>;

  export interface IfcQuerySpec {
    /** IFC class names, case-insensitive (`IfcDoor`, `IFCWALL`). Empty or absent means every product. */
    types?: string[];
    where?: QueryCondition[];
    /** Restrict to one storey, matched against the storey Name. */
    storey?: string;
    /** Restrict to one loaded model. */
    modelId?: string;
    limit?: number;
  }

  export interface ChartDatum {
    label: string;
    value: number;
    refs?: string[];
  }

  export type ViewerAction = (typeof VIEWER_ACTIONS)[number];

  /** Reference to a specific entity within a federated model set */
  export interface EntityRef {
    modelId: string;
    expressId: number;
  }

  export interface QueryCondition {
    /** A field path, see {@link parseFieldPath}. */
    path: string;
    op: QueryOperator;
    value?: string | number | boolean;
  }

  const VIEWER_ACTIONS: readonly ['select', 'isolate', 'hide', 'show', 'colorize', 'flyTo', 'resetView', 'exportCsv'];

  export type QueryOperator = (typeof QUERY_OPERATORS)[number];

  const QUERY_OPERATORS: readonly ['eq', 'neq', 'contains', 'gt', 'gte', 'lt', 'lte', 'exists', 'missing'];
}

// ── Generic group lifecycle types ─────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/sdk/src/store-group-types.ts
//   packages/sdk/src/types.ts
//   packages/create/src/in-store/group.ts
//   packages/create/src/in-store/group-graph.ts

declare namespace BimGroup {
  /** A current Root identity belonging to one explicit loaded source. */
  export type GroupStoreIdentity = EntityRef & GroupRootIdentity;

  export type GroupStoreSnapshot = GroupSnapshot & { modelId: string };

  export type GroupStoreCreateParams = Omit<GroupInStoreParams, 'RelatedObjects'> & { RelatedObjects: readonly GroupStoreIdentity[] };

  export type GroupStorePatch = Omit<GroupInStorePatch, 'RelatedObjects'> & { RelatedObjects: readonly GroupStoreIdentity[] };

  /** Reference to a specific entity within a federated model set */
  export interface EntityRef {
    modelId: string;
    expressId: number;
  }

  export interface GroupRootIdentity { expressId: number; GlobalId: string }

  export interface GroupSnapshot extends GroupRootIdentity {
    Name: string | null;
    Description: string | null;
    ObjectType: string | null;
    memberships: GroupMembershipSnapshot[];
  }

  export interface GroupInStoreParams {
    Name: string;
    Description?: string | null;
    ObjectType?: string | null;
    GlobalId?: string;
    RelatedObjects: readonly GroupRootIdentity[];
  }

  export interface GroupInStorePatch {
    Name?: string | null;
    Description?: string | null;
    ObjectType?: string | null;
    /** Entire intended membership, never an implicit append or subtraction. */
    RelatedObjects: readonly GroupRootIdentity[];
  }

  export interface GroupMembershipSnapshot {
    relationship: GroupRootIdentity;
    RelatedObjects: GroupRootIdentity[];
  }
}

// ── Modelling operation types ─────────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/create/src/in-store/wall-join.ts
//   packages/create/src/in-store/wall-join-apply.ts
//   packages/create/src/in-store/column.ts
//   packages/create/src/in-store/beam.ts
//   packages/create/src/in-store/align-boxes.ts
//   packages/create/src/in-store/element-mirror.ts
//   packages/create/src/in-store/classification.ts
//   packages/create/src/in-store/member.ts
//   packages/create/src/in-store/profile.ts
//   packages/create/src/in-store/storey/storey-model.ts
//   packages/create/src/in-store/storey/storey-add.ts
//   packages/create/src/in-store/storey/storey-level-plan.ts
//   packages/create/src/in-store/storey/storey-placement.ts
//   packages/create/src/in-store/storey/storey-validation.ts
//   packages/create/src/in-store/storey/storey-dependents.ts
//   packages/create/src/in-store/storey/storey-delete.ts
//   packages/create/src/in-store/storey/storey-suggest.ts
//   packages/create/src/in-store/storey/storey-delete-bindings.ts
//   packages/create/src/in-store/host-geometry-frame.ts
//   packages/create/src/in-store/storey/storey-attached.ts
//   packages/create/src/in-store/railing-stair-refit.ts

declare namespace BimCreate {
  export type AlignMode = 'left' | 'centre' | 'right' | 'top' | 'middle' | 'bottom';

  export interface WallJoinApplyOptions extends WallJoinOptions {
    /** Layer priorities for the relationship, by wall. Default empty. */
    priorities?: { a?: readonly number[]; b?: readonly number[] };
    /** Name for the IfcRelConnectsPathElements. */
    Name?: string;
    /**
     * For a model rebuilt from a shared room: whether the join may change this
     * record of a wall's shape (its product shape, solid or Axis). A join that
     * has to change any other is refused with {@link UnownedWallError}.
     */
    ownsRecord?: (id: number) => boolean;
  }

  export interface WallJoinOptions {
    /**
     * How far (metres, along each axis) an axis end may sit from the crossing and
     * still count as joined there. Default twice the larger thickness, which
     * covers a wall drawn to the other's face.
     */
    tolerance?: number;
    /**
     * Which wall runs through at an `L` corner, and is the relating wall of a
     * `butt` join. Default: the thicker wall, `a` on a tie. Ignored for a `T`,
     * where the path wall always runs through.
     */
    priority?: 'a' | 'b';
  }

  export interface MirrorElementsParams {
    /** Two distinct storey-local IFC XY points in metres. */
    axis: readonly [readonly [number, number], readonly [number, number]];
    copy?: boolean;
  }

  export interface ClassificationInStoreParams {
    /** Classification system's IfcClassification.Name. */
    System: string;
    Identification: string;
    Name?: string;
    Source?: string;
    Edition?: string;
    Location?: string;
    objects?: readonly number[];
  }

  export interface ColumnInStoreParams {
    /** Base centre of the column, in storey-local coordinates (metres). */
    Position: [number, number, number];
    /** Profile width along storey-local X (metres). */
    Width: number;
    /** Profile depth along storey-local Y (metres). */
    Depth: number;
    /** Extrusion height along +Z (metres). */
    Height: number;
    /**
     * The placement's `RefDirection`: where the section's local X (Width)
     * points, in storey-local coordinates. Must be horizontal; it is
     * normalised. Default `[1, 0, 0]`. Written explicitly either way, with
     * `Axis` `[0, 0, 1]`, so the column can be turned later (`rotateEntity`
     * edits the RefDirection and refuses a placement without one).
     */
    RefDirection?: [number, number, number];
    /** IfcRoot Name attribute (default `'Column'`). */
    Name?: string;
    Description?: string;
    ObjectType?: string;
    Tag?: string;
    /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
    GlobalId?: string;
  }

  /**
   * A column with a parameterised cross-section (I, L, T, U, C, circle, hollow;
   * see `ProfileSection`) in place of the `Width` x `Depth` rectangle, centred
   * on `Position`; the profile's X runs along `RefDirection`.
   */
  export interface ProfiledColumnInStoreParams extends Omit<ColumnInStoreParams, 'Width' | 'Depth'> {
    Profile: ProfileSection;
  }

  export interface BeamInStoreParams {
    Start: [number, number, number];
    End: [number, number, number];
    /** Cross-section width along local X (metres). */
    Width: number;
    /** Cross-section height along local Y (metres). */
    Height: number;
    Name?: string;
    Description?: string;
    ObjectType?: string;
    Tag?: string;
    /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
    GlobalId?: string;
  }

  /**
   * A beam with a parameterised cross-section (I, L, T, U, C, circle, hollow;
   * see `ProfileSection`) in place of the `Width` x `Height` rectangle. The
   * profile is centred on the axis; its Y is the beam's local Y.
   */
  export interface ProfiledBeamInStoreParams extends Omit<BeamInStoreParams, 'Width' | 'Height'> {
    Profile: ProfileSection;
  }

  export interface MemberInStoreParams {
    Start: [number, number, number];
    End: [number, number, number];
    Width: number;
    Height: number;
    PredefinedType?:
      | 'BRACE' | 'CHORD' | 'COLLAR' | 'MEMBER' | 'MULLION' | 'PLATE'
      | 'POST' | 'PURLIN' | 'RAFTER' | 'STRINGER' | 'STRUT' | 'STUD'
      | 'USERDEFINED' | 'NOTDEFINED';
    Name?: string;
    Description?: string;
    ObjectType?: string;
    Tag?: string;
    /** Explicit GlobalId (22-char IFC GUID); generated when omitted. */
    GlobalId?: string;
  }

  /** A member with a parameterised cross-section in place of the `Width` x `Height` rectangle. */
  export interface ProfiledMemberInStoreParams extends Omit<MemberInStoreParams, 'Width' | 'Height'> {
    Profile: ProfileSection;
  }

  export interface StoreySummary {
    readonly expressId: number;
    readonly GlobalId: string;
    readonly Name: string;
    /** Metres. */
    readonly elevation: number;
    /** Metres to the storey above, or null for the top storey. */
    readonly height: number | null;
    readonly elementCount: number;
  }

  export interface StoreySuggestion {
    readonly Name: string;
    /** Metres. */
    readonly Elevation: number;
    /** The floor-to-floor height the suggestion assumes, metres. */
    readonly Height: number;
    readonly referenceStoreyId: number;
  }

  export interface AddStoreyParams {
    readonly Name: string;
    /** Metres, in the same frame the workspace shows storey elevations. */
    readonly Elevation: number;
    readonly LongName?: string;
    readonly Description?: string;
    readonly GlobalId?: string;
    /** The storey whose conventions the new one copies; defaults to the nearest by elevation. */
    readonly referenceStoreyId?: number;
    /**
     * The IfcBuilding the storey joins. Needed when no `referenceStoreyId` is
     * given and the storeys do not already share one building: a model with
     * several buildings, or with none of its storeys aggregated yet.
     */
    readonly buildingId?: number;
  }

  export type StoreyLevelEdit =
    /** Move this storey to `Elevation` metres; storeys above stay where they are. */
    | { readonly kind: 'elevation'; readonly storeyId: number; readonly Elevation: number }
    /** Make this storey's floor-to-floor height `Height` metres; every storey above shifts. */
    | { readonly kind: 'floorHeight'; readonly storeyId: number; readonly Height: number };

  export interface StoreyLevelPlan {
    readonly edit: StoreyLevelEdit;
    readonly storeys: readonly StoreyMove[];
    readonly placements: readonly PlacementWrite[];
    /** Every product whose world position changes (for re-meshing), storeys excluded. */
    readonly moved: readonly number[];
    /** Products another storey owns that hang from a moved placement and are held in place. */
    readonly held: readonly number[];
    readonly spacing: readonly SpacingChange[];
    /** Walls attached to a storey above (or a slab) whose height follows it. */
    readonly walls: readonly WallHeightChange[];
    /** Columns, beams, members and curtain walls whose top follows their attachment (#9296). */
    readonly attached: readonly AttachedHeightChange[];
    /** Stairs refit so the top tread still lands on their storey. */
    readonly stairs: readonly StairRefit[];
    /** Railings that run up a refit stair, stretched with it. */
    readonly railings: readonly RailingRefit[];
    /** Elements a person counts as moving: openings and aggregated parts excluded. */
    readonly movedElementCount: number;
    readonly refusals: readonly StoreyRefusal[];
    readonly notices: readonly StoreyNotice[];
    /**
     * The reviewed state of what the writes start from: the moved storeys and
     * every written placement's chain (points, axes, directions). An edit to
     * any of them after review makes the plan stale.
     */
    readonly fingerprint: string;
  }

  export type StoreyDeleteMode =
    | { readonly kind: 'empty' }
    | { readonly kind: 'move'; readonly targetStoreyId: number }
    | { readonly kind: 'deleteContents' };

  export interface StoreyDeletePlan {
    readonly storeyId: number;
    readonly Name: string;
    readonly mode: StoreyDeleteMode;
    /** Everything the storey holds, openings and parts included. */
    readonly contents: readonly number[];
    /** The storey's direct children: what a move re-parents. */
    readonly roots: readonly number[];
    readonly elementCount: number;
    /** The reviewed state of the storey and its contents (records and placement chains); a later edit to any of them makes the plan stale. */
    readonly fingerprint: string;
    readonly refusals: readonly StoreyRefusal[];
    /** Relative tops that follow a different floor after deletion. */
    readonly bindings?: readonly DeletionBinding[];
    /** Products whose shapes changed while rebinding, filled by applyStoreyDelete. */
    readonly reshaped?: readonly number[];
    readonly unresizedAttachments?: readonly number[];
  }

  /** A parameterised cross-section for a beam, column or member. Metres. */
  export type ProfileSection =
    | RectangleSection
    | ISection
    | LSection
    | TSection
    | USection
    | CSection
    | CircleSection
    | RectangleHollowSection
    | CircleHollowSection;

  export interface StoreyMove {
    readonly expressId: number;
    readonly Name: string;
    /** Metres. */
    readonly from: number;
    readonly to: number;
    /** IfcBuildingStorey.Elevation to write, file units. */
    readonly elevationAttribute: number;
  }

  export interface PlacementWrite {
    readonly leaf: PlacementLeaf;
    /** Offset in the parent's frame, file units. */
    readonly offset: Vec3;
    /** The products whose ObjectPlacement this is. */
    readonly owners: readonly number[];
  }

  /** A changed floor-to-floor gap, metres. Dependent elements (walls, stairs) read these. */
  export interface SpacingChange {
    readonly lowerId: number;
    readonly upperId: number;
    readonly from: number;
    readonly to: number;
  }

  export interface WallHeightChange {
    readonly wallId: number;
    readonly storeyId: number;
    readonly targetStoreyId: number;
    /** Metres. */
    readonly from: number;
    readonly to: number;
  }

  /**
   * A column, beam, member or curtain wall whose top follows its attachment
   * (#9296). `from` and `to` are the kind's `top` measure (`storey-attached.ts`):
   * the height above its base, or a beam's top end above its placement's parent.
   */
  export interface AttachedHeightChange {
    readonly elementId: number;
    readonly kind: Exclude<AttachedKind, 'wall'>;
    readonly storeyId: number;
    readonly targetStoreyId: number;
    /** Metres. */
    readonly from: number;
    readonly to: number;
  }

  export interface StairRefit {
    readonly stairId: number;
    readonly flightId: number;
    readonly storeyId: number;
    readonly landingStoreyId: number;
    readonly from: { readonly NumberOfRisers: number; readonly RiserHeight: number };
    readonly to: { readonly NumberOfRisers: number; readonly RiserHeight: number };
  }

  export interface RailingRefit {
    readonly railingId: number;
    readonly stairId: number;
  }

  export interface StoreyRefusal {
    readonly code: StoreyRefusalCode;
    readonly message: string;
    /** The elements the refusal is about, for selection and listing. */
    readonly elementIds?: readonly number[];
    readonly params?: Readonly<Record<string, string | number>>;
  }

  /** A non-blocking note: something the edit leaves as it is, and why. */
  export interface StoreyNotice {
    /** Kind-specific text for an attachment notice; omitted by older callers. */
    readonly elementType?: 'IfcWall' | 'IfcColumn' | 'IfcBeam' | 'IfcMember' | 'IfcCurtainWall';
    readonly code: string;
    readonly message: string;
    readonly elementIds: readonly number[];
  }

  export interface DeletionBinding {
    readonly elementId: number;
    readonly kind: AttachedKind;
    readonly targetStoreyId: number | null;
    readonly targetGlobalId: string;
    /** Change in the followed floor's world Z, metres; null when there is no floor above. */
    readonly floorDelta: number | null;
    /** Physical target floor for a previously pending relative top. */
    readonly targetWorldZ: number | null;
  }

  /** Centred rectangle, XDim along profile X, YDim along profile Y. */
  export interface RectangleSection { Type: 'Rectangle'; XDim: number; YDim: number }

  /** I / H section (`IfcIShapeProfileDef`). Depth along profile Y. */
  export interface ISection {
    Type: 'I';
    OverallWidth: number;
    OverallDepth: number;
    WebThickness: number;
    FlangeThickness: number;
    FilletRadius?: number;
  }

  /** Angle (`IfcLShapeProfileDef`). Depth along profile Y, Width along X. */
  export interface LSection { Type: 'L'; Depth: number; Width: number; Thickness: number; FilletRadius?: number }

  /** Tee (`IfcTShapeProfileDef`). Flange at +Y. */
  export interface TSection {
    Type: 'T';
    Depth: number;
    FlangeWidth: number;
    WebThickness: number;
    FlangeThickness: number;
    FilletRadius?: number;
  }

  /** Channel (`IfcUShapeProfileDef`). Web at -X, flanges towards +X. */
  export interface USection {
    Type: 'U';
    Depth: number;
    FlangeWidth: number;
    WebThickness: number;
    FlangeThickness: number;
    FilletRadius?: number;
  }

  /** Cold-formed lipped channel (`IfcCShapeProfileDef`). */
  export interface CSection {
    Type: 'C';
    Depth: number;
    Width: number;
    WallThickness: number;
    Girth: number;
    InternalFilletRadius?: number;
  }

  /** Solid circle (`IfcCircleProfileDef`). */
  export interface CircleSection { Type: 'Circle'; Radius: number }

  /** Rectangular hollow section / tube (`IfcRectangleHollowProfileDef`). */
  export interface RectangleHollowSection {
    Type: 'RectangleHollow';
    XDim: number;
    YDim: number;
    WallThickness: number;
    InnerFilletRadius?: number;
    OuterFilletRadius?: number;
  }

  /** Circular hollow section / pipe (`IfcCircleHollowProfileDef`). */
  export interface CircleHollowSection { Type: 'CircleHollow'; Radius: number; WallThickness: number }

  export interface PlacementLeaf {
    readonly placementId: number;
    /** PlacementRelTo, or null for a world-rooted placement. */
    readonly parentId: number | null;
    readonly axisPlacementId: number;
    /** Location in the parent's frame, file units. */
    readonly location: Vec3;
    readonly axis: unknown;
    readonly refDirection: unknown;
  }

  export type Vec3 = [number, number, number];

  export type AttachedKind = 'wall' | 'column' | 'linear' | 'curtainWall';

  export type StoreyRefusalCode =
    | 'notFound'
    | 'invalidValue'
    | 'spacing'
    | 'crossing'
    | 'topStorey'
    | 'unplaced'
    | 'unreadablePlacement'
    | 'sharedPlacement'
    | 'notEmpty'
    | 'invalidTarget'
    | 'onlyStorey'
    | 'dependent'
    /** A reviewed plan no longer matches the model: review the edit again. */
    | 'stale'
    /** The storey holds more products than one plan may write. */
    | 'tooLarge';
}

// ── IDS validation report types ───────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/ids/src/document-types.ts
//   packages/ids/src/types.ts
//   packages/ids/src/report-types.ts
//   packages/ids/src/constraint-types.ts
//   packages/ids/src/preview/types.ts

declare namespace BimIds {
  /**
   * Complete IDS validation report — the `source.kind === 'ids'` narrowing of
   * {@link ValidationReport}. `specificationResults` is narrowed too (not just
   * `source`): every IDS consumer below needs `requirement.facet` and
   * `specification.applicability`, which the general `SpecificationResult`
   * shape doesn't carry. `IDSSpecificationResult` is itself a narrowing of
   * `SpecificationResult` (see above), so this stays a proper subtype of
   * `ValidationReport` — assignable wherever the general shape is expected
   * (e.g. `idsSlice`'s `idsValidationReport: ValidationReport | null`).
   */
  export type IDSValidationReport = Omit<ValidationReport, 'source' | 'specificationResults'> & {
    source: { kind: 'ids'; document: IDSDocument };
    specificationResults: IDSSpecificationResult[];
  };

  /**
   * IDS 1.1 PREVIEW: `instructions` on an APPLICABILITY facet, as proposed for
   * 1.1 in #154 ("add instructions to all facets"). Requirement instructions
   * stay on `IDSRequirement.instructions` (IDS 1.0); the writer refuses this
   * field on a requirement facet so there is one home per context.
   */
  export interface IDS11FacetInstructions {
    /** IDS 1.1 PREVIEW. Only set by `parseIDS(xml, { preview: { ids11: true } })`. */
    instructions?: string;
  }

  /**
   * IDS 1.1 PREVIEW: `uri` on a property, classification or material facet.
   * IDS 1.0 allows it in requirements only; the 1.1 branch also allows it in
   * applicability (#188, #251, merged upstream as PR #382). It identifies
   * the concept (for example a bSDD URI) and is never checked against a model.
   */
  export interface IDS11FacetUri {
    /**
     * On a requirement facet this is IDS 1.0 and `parseIDS` always reads it.
     * On an applicability or nested facet it is IDS 1.1 PREVIEW, only set by
     * `parseIDS(xml, { preview: { ids11: true } })`.
     */
    uri?: string;
  }

  /** Complete validation report, generalised over its source. */
  export interface ValidationReport {
    /** Present when a host deliberately restricted the candidate population.
     * A subset pass is not a whole-model compliance claim (#10371). */
    targetScope?: { kind: 'subset'; entityCount: number };
    /** What produced this report */
    source: ValidationSource;
    /** Information about every validated model */
    modelInfo: ValidationModelInfo[];
    /** When validation was performed */
    timestamp: Date;
    /** Summary statistics */
    summary: IDSValidationSummary;
    /** Results per specification */
    specificationResults: SpecificationResult[];
  }

  /** IDS Document - root container for the specification */
  export interface IDSDocument {
    /** Document metadata */
    info: IDSInfo;
    /** List of specifications */
    specifications: IDSSpecification[];
    /**
     * Raw `xsi:schemaLocation` attribute on the root element, if present.
     * The audit module checks that this points at an IDS XSD URL —
     * upstream IDS-Audit-tool flags references to other XSDs (Report 107).
     */
    schemaLocation?: string;
  }

  /** Result for a single specification against an IDS document. */
  export type IDSSpecificationResult = Omit<SpecificationResult, 'specification' | 'entityResults'> & {
    specification: IDSSpecification;
    entityResults: IDSEntityResult[];
  };

  /** Where a validation report came from. */
  export type ValidationSource =
    | { kind: 'ids'; document: IDSDocument }
    | { kind: 'rules'; ruleSet: { name: string; description?: string; fileName?: string } };

  /** Information about a validated model. */
  export interface ValidationModelInfo {
    /** Model identifier/filename */
    modelId: string;
    /** IFC schema version */
    schemaVersion: string;
    /** Total entity count */
    entityCount: number;
  }

  /** Summary statistics for the entire validation */
  export interface IDSValidationSummary {
    /** Total specifications checked */
    totalSpecifications: number;
    /** Specifications that passed */
    passedSpecifications: number;
    /** Specifications that failed */
    failedSpecifications: number;
    /** Subset of failures without a definite violation because a check was unreadable. */
    notEvaluatedSpecifications?: number;
    /** Total entities checked across all specifications */
    totalEntitiesChecked: number;
    /** Entities that passed all requirements */
    totalEntitiesPassed: number;
    /** Entities that failed one or more requirements */
    totalEntitiesFailed: number;
    /** Overall pass rate (0-100) */
    overallPassRate: number;
  }

  /** Result for a single specification, generalised over its source. */
  export interface SpecificationResult {
    /** Reference to the specification */
    specification: SpecificationSummary;
    /** Overall pass/fail status */
    status: 'pass' | 'fail' | 'not_applicable';
    /** Number of entities that matched applicability */
    applicableCount: number;
    /** Number of applicable entities that passed */
    passedCount: number;
    /** Number of applicable entities that failed */
    failedCount: number;
    /** Pass rate (0-100) */
    passRate: number;
    /** Per-entity results */
    entityResults: EntityResult[];
    /** Cardinality result (if minOccurs/maxOccurs specified) */
    cardinalityResult?: IDSCardinalityResult;
    /** Set when unevaluable (e.g. a ReDoS-rejected pattern) — `status` is `'fail'` */
    error?: string;
    /** Unreadable inputs, also retained alongside a definite failure. Null identifies a file-wide concern. */
    notEvaluated?: ReadonlyArray<{ expressId: number | null; reason: string }>;
    /** Set-level (uniqueness/aggregate) check results (PR 3 onward; never set by IDS) */
    setResults?: SetResult[];
    /** True when `setResults` was capped before every set was evaluated */
    setResultsTruncated?: boolean;
  }

  /** IDS Document metadata */
  export interface IDSInfo {
    /** Document title */
    title: string;
    /** Copyright notice */
    copyright?: string;
    /** Version string */
    version?: string;
    /** Author name */
    author?: string;
    /** Creation/modification date */
    date?: string;
    /** Purpose description */
    purpose?: string;
    /** Milestone (e.g., "Design", "Construction", "Handover") */
    milestone?: string;
    /** Description */
    description?: string;
  }

  /** Single specification within an IDS document */
  export interface IDSSpecification {
    /** Unique identifier for this specification */
    id: string;
    /** Human-readable name */
    name: string;
    /** Optional description */
    description?: string;
    /** Instructions for compliance */
    instructions?: string;
    /** IFC schema versions this applies to */
    ifcVersions: IFCVersion[];
    /**
     * The raw `@ifcVersion` attribute string, before tokenisation and
     * normalisation. The audit module uses this to flag tokens that were
     * silently dropped because they didn't map to a recognised version.
     */
    ifcVersionRaw?: string;
    /** Identifier (optional external reference) */
    identifier?: string;
    /** Applicability - which entities this specification applies to */
    applicability: IDSApplicability;
    /** Requirements - what applicable entities must satisfy */
    requirements: IDSRequirement[];
    /** Minimum occurrences (default: 0 = no minimum) */
    minOccurs?: number;
    /** Maximum occurrences ("unbounded" or number, default: unbounded) */
    maxOccurs?: number | 'unbounded';
  }

  /** Result for a single entity against an IDS specification. */
  export type IDSEntityResult = Omit<EntityResult, 'requirementResults'> & {
    requirementResults: IDSRequirementResult[];
  };

  /** Reduced specification shape shared by every validation source. */
  export interface SpecificationSummary {
    id: string;
    name: string;
    description?: string;
    ifcVersions?: string[];
    /**
     * How much a failure of this specification matters (#6372): a `'warning'`
     * failure is reported apart from failures and never fails a delivery
     * verdict. Absent means `'error'`. IDS has no severity and never sets it;
     * the rule engine copies each rule's `severity` here.
     */
    severity?: 'error' | 'warning';
  }

  /** Result for a single entity, generalised over its source. */
  export interface EntityResult {
    /** Express ID of the entity */
    expressId: number;
    /** Model ID (for multi-model support) */
    modelId: string;
    /** Entity type (e.g., "IfcWall") */
    entityType: string;
    /** Entity name (if available) */
    entityName?: string;
    /** IFC GlobalId (if available) */
    globalId?: string;
    /** Overall pass/fail status */
    passed: boolean;
    /** Results for each requirement */
    requirementResults: RequirementResult[];
  }

  /** Cardinality check result */
  export interface IDSCardinalityResult {
    /** Whether cardinality constraint was satisfied */
    passed: boolean;
    /** Actual count of applicable entities */
    actualCount: number;
    /** Expected minimum */
    minExpected?: number;
    /** Expected maximum */
    maxExpected?: number | 'unbounded';
    /** Human-readable message */
    message: string;
  }

  /**
   * A set-level check result (uniqueness / aggregate), distinct from a
   * per-entity `RequirementResult` because it describes a GROUP of entities,
   * not one. Populated starting PR 3 (rule engine); the field exists on
   * `SpecificationResult` now so IDS consumers compile against the final
   * report shape without behaviour change (IDS never populates it).
   */
  export interface SetResult {
    kind: 'duplicate' | 'aggregate';
    /** unique: the shared value; aggregate: fn + subject, e.g. `sum(Qto_….NetFloorArea)` */
    label: string;
    /** rendered groupBy key (parent name, storey name…) */
    groupKey?: string;
    /** `Level 1 (3×)` / `287.4 m²` */
    actual: string;
    /** `unique` / `> 300` */
    expected: string;
    passed: boolean;
    failureReason?: FailureReasonCode;
    /** aggregate: non-numeric members excluded */
    skipped?: number;
    members: { modelId: string; expressId: number }[];
  }

  export type IFCVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3_ADD2' | 'IFC4X3';

  /** Applicability definition - all facets must match (AND logic) */
  export interface IDSApplicability {
    /** All facets must match for entity to be applicable */
    facets: IDSFacet[];
    /**
     * Raw `@cardinality` attribute string from the XML. The IDS 1.0 spec
     * does not allow `cardinality` on `<applicability>` (it is meaningless
     * there); upstream IDS-Audit-tool flags it as an authoring mistake.
     * Preserved here so the auditor can do the same check.
     */
    cardinality?: string;
  }

  /** Requirement definition */
  export interface IDSRequirement {
    /** Unique identifier */
    id: string;
    /** The facet that defines what must be satisfied */
    facet: IDSFacet;
    /** Optionality of this requirement */
    optionality: RequirementOptionality;
    /**
     * The raw `@cardinality` attribute string from the XML, when present
     * but not equal to one of the canonical XSD enum values
     * (`required` / `optional` / `prohibited`). Preserved so the auditor
     * can flag values like `"Required"` or `"Invalid"` that the parser
     * silently mapped to the default. `undefined` when the attribute was
     * absent or already canonical.
     */
    cardinalityRaw?: string;
    /** Human-readable description */
    description?: string;
    /** Instructions for achieving compliance */
    instructions?: string;
  }

  /**
   * Result for a single requirement check against an IDS specification — the
   * `IDSRequirement`-typed narrowing of {@link RequirementResult}. `requirement`
   * carries the real parsed requirement (facet, cardinalityRaw, …), enriched
   * with the `label` the general shape requires (see the note above
   * {@link ValidationSource}).
   */
  export type IDSRequirementResult = Omit<RequirementResult, 'requirement' | 'facetType'> & {
    requirement: IDSRequirement & Pick<RequirementSummary, 'label'>;
    facetType: FacetType;
  };

  /** Result for a single requirement check, generalised over its source. */
  export interface RequirementResult {
    /** Reference to the requirement */
    requirement: RequirementSummary;
    /** Pass/fail status */
    status: 'pass' | 'fail' | 'not_applicable';
    /** The kind of check that was performed */
    facetType: CheckKind;
    /** Human-readable description of what was checked (translated) */
    checkedDescription: string;
    /** Human-readable failure reason (translated IDS text, or a `FailureReasonCode`) */
    failureReason?: string;
    /** Actual value found */
    actualValue?: string;
    /** Expected value/constraint description */
    expectedValue?: string;
    /** Detailed failure information (IDS only) */
    failure?: IDSFailureDetail;
  }

  /** Closed set of failure reasons for the generalised report (PR 3 onward emits the set-check kinds). */
  export type FailureReasonCode =
    | 'absent'
    | 'mismatch'
    | 'notNumeric'
    | 'cardinality'
    | 'duplicate'
    | 'aggregate'
    | 'notDate';

  /** Union of all facet types */
  export type IDSFacet =
    | IDSEntityFacet
    | IDSAttributeFacet
    | IDSPropertyFacet
    | IDSClassificationFacet
    | IDSMaterialFacet
    | IDSPartOfFacet;

  export type RequirementOptionality = 'required' | 'optional' | 'prohibited';

  /** Reduced requirement shape shared by every validation source. */
  export interface RequirementSummary {
    id: string;
    label: string;
    optionality: RequirementOptionality;
  }

  export type FacetType = IDSFacet['type'];

  /** The kind of check a requirement result represents. */
  export type CheckKind = FacetType | 'quantity' | 'spatial' | 'model' | 'unique' | 'aggregate' | 'compare';

  /** Detailed failure information */
  export interface IDSFailureDetail {
    /** Failure type */
    type: FailureType;
    /**
     * Field that failed, as a bare name (e.g., "Name", "Pset_WallCommon.FireRating").
     * When a missing-name facet names a pattern or enumeration rather than one
     * value, this is the constraint's description and equals `expected`.
     */
    field?: string;
    /** Actual value found */
    actual?: string;
    /** Expected value or constraint description */
    expected?: string;
    /** Additional context */
    context?: Record<string, string>;
  }

  /** Entity facet - match by IFC entity type */
  export interface IDSEntityFacet extends IDS11FacetInstructions {
    type: 'entity';
    /** Entity type name constraint (e.g., "IFCWALL") */
    name: IDSConstraint;
    /** Optional predefined type constraint */
    predefinedType?: IDSConstraint;
  }

  /** Attribute facet - match by IFC attribute value */
  export interface IDSAttributeFacet extends IDS11FacetInstructions {
    type: 'attribute';
    /** Attribute name constraint (e.g., "Name", "Description") */
    name: IDSConstraint;
    /** Optional value constraint */
    value?: IDSConstraint;
  }

  /** Property facet - match by property set and property value */
  export interface IDSPropertyFacet extends IDS11FacetInstructions, IDS11FacetUri {
    type: 'property';
    /** Property set name constraint */
    propertySet: IDSConstraint;
    /** Property name constraint */
    baseName: IDSConstraint;
    /** Optional data type constraint (e.g., "IFCLABEL", "IFCREAL") */
    dataType?: IDSConstraint;
    /** Optional value constraint */
    value?: IDSConstraint;
  }

  /** Classification facet - match by classification reference */
  export interface IDSClassificationFacet extends IDS11FacetInstructions, IDS11FacetUri {
    type: 'classification';
    /** Optional classification system name constraint */
    system?: IDSConstraint;
    /** Optional classification value/code constraint */
    value?: IDSConstraint;
  }

  /** Material facet - match by material assignment */
  export interface IDSMaterialFacet extends IDS11FacetInstructions, IDS11FacetUri {
    type: 'material';
    /** Optional material value/name constraint */
    value?: IDSConstraint;
  }

  /** PartOf facet - match by spatial/compositional relationship */
  export interface IDSPartOfFacet extends IDS11FacetInstructions {
    type: 'partOf';
    /** Relationship type (normalised; defaults to `IfcRelContainedInSpatialStructure` when unrecognised). */
    relation: PartOfRelation;
    /** The XML relation string when it is not a recognised {@link PartOfRelation}; the auditor flags it. */
    rawRelation?: string;
    /** No `relation` in the XML: any part-of relation counts, recursively (IDS 1.0, #7401); `relation` then holds the containment default. */
    anyRelation?: boolean;
    /** Optional entity constraint for the related parent */
    entity?: IDSEntityFacet;
    /** IDS 1.1 PREVIEW (#379, draft PR #380): further facets the related parent must satisfy. */
    facets?: Array<IDSAttributeFacet | IDSPropertyFacet | IDSClassificationFacet | IDSMaterialFacet>;
  }

  /** Types of validation failures */
  export type FailureType =
    // Entity failures
    | 'ENTITY_TYPE_MISMATCH'
    | 'PREDEFINED_TYPE_MISMATCH'
    | 'PREDEFINED_TYPE_MISSING'
    // Attribute failures
    | 'ATTRIBUTE_MISSING'
    | 'ATTRIBUTE_VALUE_MISMATCH'
    | 'ATTRIBUTE_PATTERN_MISMATCH'
    // Property failures
    | 'PSET_MISSING'
    | 'PROPERTY_MISSING' | 'PROPERTY_EMPTY' // empty: null/''/UNKNOWN, not "wrong" (#6117)
    | 'PROPERTY_VALUE_MISMATCH'
    | 'PROPERTY_DATATYPE_MISMATCH'
    | 'PROPERTY_DATATYPE_UNKNOWN' // property found, its dataType is not known here (#5224)
    | 'PROPERTY_OUT_OF_BOUNDS'
    // Classification failures
    | 'CLASSIFICATION_MISSING'
    | 'CLASSIFICATION_SYSTEM_MISMATCH'
    | 'CLASSIFICATION_VALUE_MISMATCH'
    | 'CLASSIFICATION_UNRESOLVED' // classified, but attributes unreadable here (#3948)
    // Material failures
    | 'MATERIAL_MISSING'
    | 'MATERIAL_VALUE_MISMATCH'
    | 'MATERIAL_UNRESOLVED' // materially associated, but attributes unreadable here (#5227)
    // PartOf failures
    | 'PARTOF_RELATION_MISSING'
    | 'PARTOF_ENTITY_MISMATCH'
    | 'PARTOF_PREDEFINED_TYPE_MISMATCH'
    | 'PARTOF_PREDEFINED_TYPE_MISSING'
    // Prohibited failures
    | 'PROHIBITED_ATTRIBUTE_EXISTS'
    | 'PROHIBITED_PROPERTY_EXISTS'
    | 'PROHIBITED_CLASSIFICATION_EXISTS'
    | 'PROHIBITED_MATERIAL_EXISTS';

  export type IDSConstraint =
    | IDSSimpleValue
    | IDSPatternConstraint
    | IDSEnumerationConstraint
    | IDSBoundsConstraint;

  export type PartOfRelation =
    | 'IfcRelAggregates'
    | 'IfcRelAssignsToGroup'
    | 'IfcRelContainedInSpatialStructure'
    | 'IfcRelNests'
    | 'IfcRelVoidsElement'
    | 'IfcRelFillsElement'
    // The IDS XSD enumerates voids+fills as a SINGLE space-separated token
    // (`IFCRELVOIDSELEMENT IFCRELFILLSELEMENT`). It models the chained
    // relationship that links an element to its host building element
    // *through an opening* — e.g. a window fills an opening that voids a
    // wall. See https://github.com/buildingSMART/IDS/issues/278.
    | 'IfcRelVoidsElement IfcRelFillsElement';

  /** Simple value - exact match */
  export interface IDSSimpleValue {
    type: 'simpleValue';
    /** The exact value to match */
    value: string;
    /** IDS 1.1 PREVIEW (#418): numeric tolerance rule; unset means IDS 1.0. */
    toleranceRule?: IDS11ToleranceRule;
  }

  /** Pattern constraint - regex match */
  export interface IDSPatternConstraint {
    type: 'pattern';
    /** XSD regex pattern */
    pattern: string;
    /**
     * The originating `xs:restriction @base` (e.g. `xs:string`, `xs:integer`).
     * Set when the constraint came from an `<xs:restriction>` element; the
     * auditor uses it to determine compatibility with an IFC dataType
     * without inferring the base from the constraint shape.
     */
    base?: string;
    /**
     * Facets of the SAME `<xs:restriction>` beyond this one. XSD facets in
     * a single restriction are conjunctive — a value must satisfy every
     * one — but one `IDSConstraint` expresses only one family, so
     * `parseRestriction` keeps the first here and hangs the rest off this
     * list for `matchConstraint` to require as well. Unset for the
     * overwhelmingly common single-family restriction. Matching
     * (`matchConstraint`) and the two description paths
     * (`formatConstraint`, `TranslationService.describeConstraint`)
     * account for it, and so do the IDS-document auditors under `audit/`
     * (coherence and predefined-type checks visit every sibling, IDS-010).
     */
    and?: readonly IDSConstraint[];
  }

  /** Enumeration constraint - one of a list of values */
  export interface IDSEnumerationConstraint {
    type: 'enumeration';
    /** List of allowed values */
    values: string[];
    /** IDS 1.1 PREVIEW (#418): numeric tolerance rule; unset means IDS 1.0. */
    toleranceRule?: IDS11ToleranceRule;
    /**
     * The originating `xs:restriction @base` (e.g. `xs:string`,
     * `xs:integer`). Set when the constraint came from an
     * `<xs:restriction>`; numeric/boolean enumerations carry their base
     * here so the auditor doesn't false-positive a string-base mismatch.
     */
    base?: string;
    /**
     * Facets of the SAME `<xs:restriction>` beyond this one. XSD facets in
     * a single restriction are conjunctive — a value must satisfy every
     * one — but one `IDSConstraint` expresses only one family, so
     * `parseRestriction` keeps the first here and hangs the rest off this
     * list for `matchConstraint` to require as well. Unset for the
     * overwhelmingly common single-family restriction. Matching
     * (`matchConstraint`) and the two description paths
     * (`formatConstraint`, `TranslationService.describeConstraint`)
     * account for it, and so do the IDS-document auditors under `audit/`
     * (coherence and predefined-type checks visit every sibling, IDS-010).
     */
    and?: readonly IDSConstraint[];
  }

  /** Bounds constraint - numeric range or string length */
  export interface IDSBoundsConstraint {
    type: 'bounds';
    /** Minimum inclusive value */
    minInclusive?: number;
    /** Maximum inclusive value */
    maxInclusive?: number;
    /** Minimum exclusive value */
    minExclusive?: number;
    /** Maximum exclusive value */
    maxExclusive?: number;
    /** xs:length — exact string length */
    length?: number;
    /** xs:minLength — minimum string length */
    minLength?: number;
    /** xs:maxLength — maximum string length */
    maxLength?: number;
    /** xs:totalDigits — maximum number of significant decimal digits */
    totalDigits?: number;
    /** xs:fractionDigits — maximum number of digits after the decimal point */
    fractionDigits?: number;
    /**
     * The originating `xs:restriction @base` (e.g. `xs:double`,
     * `xs:integer`). Set when the constraint came from an
     * `<xs:restriction>` so the auditor can compare against the IFC
     * dataType's backing type directly.
     */
    base?: string;
    /**
     * Facets of the SAME `<xs:restriction>` beyond this one. XSD facets in
     * a single restriction are conjunctive — a value must satisfy every
     * one — but one `IDSConstraint` expresses only one family, so
     * `parseRestriction` keeps the first here and hangs the rest off this
     * list for `matchConstraint` to require as well. Unset for the
     * overwhelmingly common single-family restriction. Matching
     * (`matchConstraint`) and the two description paths
     * (`formatConstraint`, `TranslationService.describeConstraint`)
     * account for it, and so do the IDS-document auditors under `audit/`
     * (coherence and predefined-type checks visit every sibling, IDS-010).
     */
    and?: readonly IDSConstraint[];
    /**
     * The bound facets of an `xs:date` / `xs:dateTime` / `xs:time` /
     * `xs:duration` restriction, as their validated lexical text. Those
     * value spaces are not numbers, so the numeric `min*` / `max*` fields
     * above stay unset for them and the bounds live here instead, compared
     * in the base's own order (#7399).
     */
    temporalBounds?: {
      minInclusive?: string;
      maxInclusive?: string;
      minExclusive?: string;
      maxExclusive?: string;
    };
    /**
     * Facets whose `<xs:*Inclusive|Exclusive|Length|Digits>` element was
     * PRESENT in the source `<xs:restriction>` but whose `@value` is not in
     * the lexical space the facet requires: for a min/max bound, the
     * restriction `@base`'s (#7399); for a length or digit-count facet, a
     * non-negative integer — e.g. a typo'd `"6O"` (letter O), the European
     * decimal `"6,5"`, or `"2024-13-01"` under `xs:date`. Distinct from a facet that was
     * never present at all: the corresponding numeric field above is
     * `undefined` in BOTH cases, but only this list distinguishes "no
     * such constraint" from "the author tried to constrain this and
     * failed." `matchBounds` fails closed (rejects every value) when this
     * is non-empty, rather than silently treating a botched restriction
     * as unbounded.
     */
    unparseableFacets?: readonly { readonly facet: string; readonly rawValue: string }[];
  }

  /**
   * IDS 1.1 PREVIEW: the tolerance rule a simple value or enumeration is
   * compared with. `'ids11-418'` is the #418 candidate: bounds
   * `v ∓ (|v|·1e-6 + 1e-6)`, each rounded to 15 decimal places (half to even),
   * compared inclusively. Set on value constraints by the preview parser.
   */
  export type IDS11ToleranceRule = 'ids11-418';
}

// ── Clash engine types ────────────────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/clash/src/types.ts
//   packages/clash/src/disciplines.ts
//   packages/spatial/src/aabb.ts

declare namespace BimClash {
  export interface ClashResult {
    clashes: Clash[];
    summary: ClashSummary;
    /** Present only when a cap dropped work — never silent. */
    truncated?: { reason: string; droppedPairs: number };
    rulesRun: ClashRule[];
    /**
     * Selector match coverage for every rule in `rulesRun`, in the same order.
     * This is the raw signal for distinguishing "ran and found nothing" from
     * "no rule matched anything in this model" — see
     * {@link classifyRuleCoverage} for the presentation-facing classification.
     * Populated by every engine-produced result (`runClash`, `findDuplicates`);
     * optional only so hand-built `ClashResult` fixtures in tests don't need it.
     */
    ruleCoverage?: ClashRuleCoverage[];
    settings: { tolerance: number; excludeVoidsAndHosts: boolean };
  }

  /** A cluster of related clashes — the unit of a single BCF topic (Phase 2). */
  export interface ClashGroup {
    id: string;
    title: string;
    members: Clash[];
    bounds: AABB;
    representativePoint: Vec3;
    severity: ClashSeverity;
    discipline?: string;
    storey?: string;
  }

  /** A single detection rule. Omit `b` for a self-clash within selection `a`. */
  export interface ClashRule {
    id: string;
    name: string;
    /** Selector for set A (e.g. `IfcDuct*|IfcPipe*`, `!IfcSpace`). */
    a: string;
    /** Selector for set B. Omitted ⇒ self-clash within A. */
    b?: string;
    /**
     * Explicit membership for set A — `clashMemberKey(model, ref)` strings. When
     * present it REPLACES the `a` selector, so a caller that can resolve a richer
     * filter than a type name (properties, attributes, storeys) against the model
     * can express it. An empty array means "matched nothing", never "everything".
     * See `members.ts`.
     */
    membersA?: readonly string[];
    /** Explicit membership for set B, replacing the `b` selector. See `membersA`. */
    membersB?: readonly string[];
    mode: ClashMode;
    /** Touching band (m). Defaults to the run-level tolerance. */
    tolerance?: number;
    /** Required gap (m) for `clearance` mode. */
    clearance?: number;
    /** Explicit severity; otherwise inferred from the discipline matrix. */
    severity?: ClashSeverity;
    /** Emit `touch`-classified results instead of suppressing them. */
    reportTouch?: boolean;
  }

  export interface ClashRulePreset {
    id: string;
    name: string;
    description: string;
    severity: ClashSeverity;
    selectorA: string;
    selectorB: string;
  }

  export interface Clash {
    /** Stable id: derived from the two durable keys + rule id. */
    id: string;
    a: ClashElementRef;
    b: ClashElementRef;
    rule: string;
    status: ClashStatus;
    /** Signed: `<0` penetration depth, `>0` gap. */
    distance: number;
    /**
     * Provenance of `distance`. The engine always sets it; it is optional only so
     * that a clash rehydrated from a run recorded before this field existed stays
     * assignable — absent means "unknown", never "measured".
     */
    distanceKind?: ClashDistanceKind;
    /**
     * For a `hard` clash, the float32 noise floor of `distance` along the
     * direction that depth was measured: the depth at or below which the engine
     * would have classified the pair as `touch` (#5405). Derived from the
     * elements' own coordinates on that axis and their sizes, never from their
     * distance from the origin along other axes, so it does not change under a
     * translation orthogonal to the depth. `isTouching` uses it for its default
     * band (#5639).
     *
     * Set by the engine on every `hard` clash, absent on every other status.
     * Optional so that a clash recorded before this field existed (or
     * rehydrated from BCF/JSON without it) stays assignable; `isTouching` then
     * falls back to its older coordinate-magnitude band.
     */
    depthFloor?: number;
    /** True contact point (hard) or closest-point midpoint (clearance/touch). */
    point: Vec3;
    /** Overlap region (hard) or closest-segment box (clearance/touch). */
    bounds: AABB;
    severity: ClashSeverity;
  }

  export interface ClashSummary {
    total: number;
    byRule: Record<string, number>;
    byTypePair: Record<string, number>;
    bySeverity: Record<ClashSeverity, number>;
    byStorey?: Record<string, number>;
  }

  /**
   * How many elements a rule's selectors actually matched in THIS model, before
   * any geometry test ran. `matchedB` is `null` for a self-clash rule (no `b`
   * selector). A rule with `matchedA === 0` or `matchedB === 0` never compared a
   * single pair — its selector simply doesn't describe anything in this model
   * (e.g. an MEP selector run against an infrastructure model).
   */
  export interface ClashRuleCoverage {
    rule: string;
    matchedA: number;
    matchedB: number | null;
    /**
     * Whether each side was resolved from explicit membership (`membersA` /
     * `membersB`) rather than from its type selector. A caller explaining an
     * empty side needs it and cannot recover it from `rulesRun`, which
     * deliberately drops the resolved member lists. Absent on a result recorded
     * before this existed — which is the same thing as "by selector".
     */
    fromMembersA?: boolean;
    fromMembersB?: boolean;
    /**
     * The durable `key` (IfcGUID / USD prim path) of every element THIS rule
     * matched on each side, deduplicated and sorted for determinism — not just
     * a count. `compareClashRevisions` (revision.ts) needs this to ask "was
     * this SPECIFIC element re-examined?", which `matchedA`/`matchedB` (counts
     * only) cannot answer: a narrowed selector that drops one previously-
     * matched element while keeping the total count non-zero is invisible to a
     * count-only check. `matchedKeysB` mirrors `matchedB`'s `null` for a
     * self-clash rule (no `b` side). Absent (not just empty) on a result
     * recorded before this existed, or from a hand-built fixture — callers
     * MUST treat an absent `matchedKeysA` as "cannot verify", never as "matched
     * nothing".
     */
    matchedKeysA?: readonly string[];
    matchedKeysB?: readonly string[] | null;
    /** Model-qualified union of both matched sides, for object-based quality gates (#9259).
     * The per-load ref distinguishes objects even when GlobalIds are repeated. */
    matchedElements?: readonly { model: string; key: string; ref: number }[];
    /**
     * Broad-phase candidate pairs the geometry kernel actually narrow-phase
     * tested for THIS rule (`RuleDetection.candidatesProcessed` in
     * `engine-ts/kernel.ts`), surfaced here so a caller can tell "matched
     * elements on both sides AND compared some of them" apart from "matched
     * elements on both sides but the broad phase found nothing worth testing".
     * `matchedA`/`matchedB` alone cannot make that distinction — they are
     * selector-match counts taken before any geometry runs, so they read as
     * full coverage even when the broad phase (BVH margin query) ends up
     * empty (#4244).
     *
     * `0` here is NOT on its own evidence of a problem: two selected groups
     * that are genuinely far apart (further than the rule's tolerance/
     * clearance margin) legitimately produce zero candidate pairs and a real
     * `'clean'` result — that is the ordinary, correct outcome for a rule
     * whose matched elements never come close to touching. `classifyRuleCoverage`
     * does not treat this field as a coverage signal for exactly that reason;
     * it exists as a diagnostic a caller can inspect when a `'clean'` result
     * looks suspicious for other reasons (e.g. a much larger selector match
     * count than expected), not as an automatic verdict. Absent on a result
     * recorded before this field existed, or from a hand-built fixture.
     */
    candidatesExamined?: number;
  }

  /**
   * Axis-aligned bounding box
   */
  export interface AABB {
    min: [number, number, number];
    max: [number, number, number];
  }

  /** A 3-component vector `[x, y, z]`. */
  export type Vec3 = [number, number, number];

  export type ClashSeverity = 'critical' | 'major' | 'minor' | 'info';

  /**
   * What a rule looks for between two solids:
   * - `hard`      interpenetration (penetration depth beyond tolerance)
   * - `clearance` separated but within the required gap
   */
  export type ClashMode = 'hard' | 'clearance';

  /** The element identity carried on a `Clash` (no geometry). */
  export interface ClashElementRef {
    key: string;
    ref: number;
    /** This run found distinct source objects with this key in the same model.
     * Review/exclusion identity must include ref rather than trust the repeated key. */
    keyAmbiguous?: true;
    model: string;
    tag: string;
    name?: string;
  }

  /** How a detected clash is classified. `touch` is suppressed unless opted in. */
  export type ClashStatus = 'hard' | 'clearance' | 'touch';

  /**
   * How a clash's `distance` was obtained — the two are NOT interchangeable and
   * were indistinguishable in the output before this field existed.
   *
   * - `'mesh'` — measured on the triangle meshes. For `clearance` it is the
   *   exact triangle-to-triangle gap. For `touch` it is usually that same exact
   *   gap, with one exception: a pair whose every candidate depth falls below
   *   the pair's f32 precision floor also reports `touch`, with `distance: 0`
   *   and `distanceKind: 'mesh'` — there the 0 is a CLASSIFICATION (the
   *   surfaces are flush to within what the f32 source coordinates can
   *   represent; nothing is measurably penetrating), not a measured gap.
   *   For a hard clash it is the exact
   *   box-box penetration depth (minimum translation distance along a
   *   separating axis, Gottschalk), certified only when BOTH elements are —
   *   within tolerance — rectangular boxes (`obb.ts`); this replaced an
   *   earlier "deepest crossing-triangle vertex" probe that was a sampling
   *   artifact, converging to 0 as a mesh was retessellated instead of to the
   *   true depth (PR #2536).
   * - `'estimate'` — an uncertified depth: the smallest overlapping dimension of
   *   the two element AABBs, or for a box through-penetration that value capped
   *   by the box-box minimum translation distance (see below). Reported for a hard clash whenever the narrow phase could not
   *   certify a box-box depth. That happens in four shapes, all common in real
   *   models: either element is not (confirmed) a box; surfaces that only
   *   coincide (stacked layers sharing a footprint); one solid modelled wholly
   *   inside another; and a member piercing clean through the other — even
   *   when BOTH are boxes, because the box-box minimum-translation-distance is
   *   then dominated by the piercing member's own extent along the shared
   *   axis, not by the material it actually crossed, and is withheld from
   *   `'mesh'` for exactly that reason. The value is then a property of the two
   *   BOXES, not of the solids — it can equal an element's own thickness rather
   *   than how far the two actually interpenetrate. Treat it as an indication of
   *   scale, not as a measurement. For a through-penetration between two boxes
   *   it never exceeds the box-box minimum translation distance, a distance
   *   proven to separate them (#5742).
   */
  export type ClashDistanceKind = 'mesh' | 'estimate';
}

// ── Cost SDK types ────────────────────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/sdk/src/cost-types.ts
//   packages/sdk/src/types.ts
//   packages/create/src/types-cost.ts

declare namespace BimCost {
  export interface CostGraphData {
    modelId: string;
    source: 'loaded-source';
    SchemaVersion: CostSchemaVersion;
    CostSchedules: CostScheduleData[];
    CostItems: CostItemData[];
    CostValues: CostValueData[];
    CostQuantities: CostQuantityData[];
    Units: CostUnitData[];
    MeasuresWithUnit: CostMeasureWithUnitData[];
    ProjectUnits: Partial<Record<CostQuantityDimension, EntityRef>>;
    Relationships: CostRelationshipData[];
    Diagnostics: CostDiagnosticData[];
    HasCostData: boolean;
    Currency?: string;
  }

  export interface CostScheduleData {
    ref: EntityRef;
    GlobalId?: string; Name?: string; Description?: string; ObjectType?: string;
    Identification?: string; PredefinedType?: string; Status?: string;
    SubmittedOn?: string; UpdateDate?: string; ID?: string;
  }

  export interface CostItemData {
    ref: EntityRef;
    GlobalId?: string; Name?: string; Description?: string; ObjectType?: string;
    Identification?: string; PredefinedType?: string;
    CostValues?: EntityRef[]; CostQuantities?: EntityRef[];
  }

  export interface CostValueData {
    ref: EntityRef;
    Type?: 'IfcCostValue' | 'IfcAppliedValue';
    Name?: string; Description?: string; AppliedValue?: CostAppliedValueData;
    UnitBasis?: EntityRef; InvalidUnitBasis?: boolean; ApplicableDate?: string;
    FixedUntilDate?: string; Category?: string; Condition?: string;
    InvalidCondition?: boolean; ArithmeticOperator?: string; Components?: EntityRef[];
    CostType?: string;
  }

  export interface CostEvaluationOptions {
    /** Decimal significant-digit precision from 1 through 10,000. Defaults to 34 (decimal128). */
    Precision?: number;
  }

  export interface CostEvaluationData {
    ref: EntityRef; Amount?: string; Currency?: string;
    Dimension?: CostQuantityDimension | 'ratio'; QuantityApplied?: string;
    Diagnostics: CostDiagnosticData[];
  }

  /** IfcCostSchedule (IfcControl). */
  export interface CostScheduleParams {
    Name: string;
    Description?: string;
    ObjectType?: string;
    Identification?: string;
    PredefinedType?: CostSchedulePredefinedType;
    Status?: string;
    /** IfcDateTime, e.g. '2026-03-01T09:00:00'. */
    SubmittedOn?: string;
    /** IfcDateTime. */
    UpdateDate?: string;
  }

  /** IfcCostItem. */
  export interface CostItemParams {
    Name: string;
    Description?: string;
    ObjectType?: string;
    Identification?: string;
    PredefinedType?: CostItemPredefinedType;
    /**
     * expressIds of IfcCostValue / IfcAppliedValue entities, in the order they
     * must appear. Absent (undefined) writes `$`; an empty array is rejected.
     */
    CostValues?: number[];
    /**
     * expressIds of IfcPhysicalQuantity entities, in order. Absent writes `$`;
     * an empty array is rejected.
     */
    CostQuantities?: number[];
  }

  /**
   * IfcCostValue.
   *
   * `AppliedValue` and `Components` are NOT interchangeable and this builder
   * never derives one from the other: a value that carried a literal
   * `AppliedValue` in the source is written with that literal and no
   * `Components`, and a value that was the sum of its `Components` is written
   * with `Components` and an absent `AppliedValue`. Normalising either way would
   * change what the file says about where the number came from.
   */
  export interface CostValueParams {
    Name?: string;
    Description?: string;
    /** Literal typed value, written as a named SELECT branch. */
    AppliedValue?: CostTypedValue;
    /**
     * expressId of an IfcMeasureWithUnit, the entity branch of
     * IfcAppliedValueSelect. Mutually exclusive with `AppliedValue`.
     */
    AppliedValueRef?: number;
    /**
     * expressId of an IfcMeasureWithUnit giving the basis this rate is quoted
     * per — a rate "per 100 m²" has a UnitBasis of 100 SQUARE_METRE. It is a
     * divisor, not a label: dropping or inventing it moves the amount by whole
     * orders of magnitude.
     */
    UnitBasis?: number;
    /** IfcDate. */
    ApplicableDate?: string;
    /** IfcDate. */
    FixedUntilDate?: string;
    Category?: string;
    Condition?: string;
    ArithmeticOperator?: CostArithmeticOperator;
    /**
     * expressIds of the IfcAppliedValue / IfcCostValue entities this value is
     * computed from, in order. Absent writes `$`; an empty array is rejected.
     * Repeating an expressId shares that entity rather than copying it.
     */
    Components?: number[];
  }

  /** IfcPhysicalSimpleQuantity, as referenced from IfcCostItem.CostQuantities. */
  export interface CostQuantityParams {
    Kind: CostQuantityKind;
    Name: string;
    Value: number;
    Description?: string;
    /** expressId of the unit entity this quantity is measured in. */
    Unit?: number;
    Formula?: string;
  }

  export type CostSchemaVersion = 'IFC2X3' | 'IFC4' | 'IFC4X3' | 'IFC5';

  export interface CostQuantityData {
    ref: EntityRef; Type: string; Name?: string; Description?: string; Unit?: EntityRef;
    InvalidUnit?: boolean; LengthValue?: string; AreaValue?: string; VolumeValue?: string;
    CountValue?: string; WeightValue?: string; TimeValue?: string; NumberValue?: string;
    Formula?: string; Dimension?: CostQuantityDimension; HasQuantities?: EntityRef[];
    InvalidHasQuantities?: boolean;
  }

  export interface CostUnitData {
    ref: EntityRef; Type: string; UnitType?: string; Prefix?: string; Name?: string;
    Symbol?: string; Currency?: string; Dimension?: CostQuantityDimension; Scale?: string;
  }

  export interface CostMeasureWithUnitData {
    ref: EntityRef; ValueComponent: string; UnitComponent: EntityRef;
    ValueType?: string; ValueDimension?: CostQuantityDimension;
  }

  export type CostQuantityDimension = 'length' | 'area' | 'volume' | 'mass' | 'time' | 'count' | 'number';

  /** Reference to a specific entity within a federated model set */
  export interface EntityRef {
    modelId: string;
    expressId: number;
  }

  export interface CostRelationshipData {
    ref: EntityRef; Type: CostRelationshipType; GlobalId?: string; Name?: string;
    Description?: string; RelatedObjects?: EntityRef[]; InvalidRelatedObjects?: boolean;
    InvalidReferences?: boolean; RelatedDefinitions?: EntityRef[]; RelatingControl?: EntityRef;
    RelatingObject?: EntityRef; RelatingProduct?: EntityRef; RelatingProcess?: EntityRef;
    RelatingContext?: EntityRef; RelatingAppliedValue?: EntityRef; ComponentOfTotal?: EntityRef;
    Components?: EntityRef[]; ArithmeticOperator?: string;
  }

  export interface CostDiagnosticData {
    Code: CostDiagnosticCode;
    Message: string;
    Severity: 'warning' | 'error';
    ref?: EntityRef;
    RelatedRef?: EntityRef;
  }

  export type CostAppliedValueData =
    | { Kind: 'Typed'; Type: string; Value: string }
    | { Kind: 'Reference'; ref: EntityRef }
    | { Kind: 'Unsupported'; Raw: unknown; InvalidNumber?: boolean };

  /** IfcCostScheduleTypeEnum (IFC4 / IFC4X3). */
  export type CostSchedulePredefinedType =
    | 'BUDGET' | 'COSTPLAN' | 'ESTIMATE' | 'TENDER'
    | 'PRICEDBILLOFQUANTITIES' | 'UNPRICEDBILLOFQUANTITIES' | 'SCHEDULEOFRATES'
    | 'USERDEFINED' | 'NOTDEFINED';

  /** IfcCostItemTypeEnum (IFC4 / IFC4X3). */
  export type CostItemPredefinedType = 'USERDEFINED' | 'NOTDEFINED';

  /** A typed IFC measure: the SELECT branch plus its numeric value. */
  export interface CostTypedValue {
    Type: CostMeasureType;
    Value: number;
  }

  /** IfcArithmeticOperatorEnum (MODULO is accepted only when the target schema is IFC4X3). */
  export type CostArithmeticOperator = 'ADD' | 'DIVIDE' | 'MODULO' | 'MULTIPLY' | 'SUBTRACT';

  /** The IfcPhysicalSimpleQuantity subtypes a cost item can take quantities from. */
  export type CostQuantityKind =
    | 'IfcQuantityLength' | 'IfcQuantityArea' | 'IfcQuantityVolume'
    | 'IfcQuantityWeight' | 'IfcQuantityTime' | 'IfcQuantityCount'
    | 'IfcQuantityNumber';

  export type CostRelationshipType =
    | 'IfcRelAssignsToControl' | 'IfcRelAssignsToProduct' | 'IfcRelAssignsToProcess'
    | 'IfcRelNests' | 'IfcRelDeclares' | 'IfcRelAssociatesAppliedValue'
    | 'IfcRelSchedulesCostItems' | 'IfcAppliedValueRelationship';

  export type CostDiagnosticCode =
    | 'IFC2X3_PARTIAL_READ' | 'UNSUPPORTED_SCHEMA' | 'MISSING_REFERENCE' | 'INVALID_LIST'
    | 'MULTIPLE_NESTING_PARENTS' | 'NESTING_CYCLE' | 'QUANTITY_CYCLE' | 'VALUE_CYCLE'
    | 'MISSING_VALUE' | 'INVALID_NUMBER' | 'UNSUPPORTED_APPLIED_VALUE' | 'UNSUPPORTED_CONDITION'
    | 'UNSUPPORTED_UNIT' | 'INCOMPATIBLE_UNIT' | 'MISSING_CURRENCY' | 'MIXED_CURRENCY'
    | 'DIVISION_BY_ZERO' | 'PENDING_EDIT_NOT_APPLIED';

  /**
   * The SELECT branch names this builder will write for a typed IFC value.
   *
   * `IfcCostValue.AppliedValue` is an `IfcAppliedValueSelect` and
   * `IfcMeasureWithUnit.ValueComponent` is an `IfcValue` — both SELECTs, so STEP
   * requires the branch to be named: `IFCMONETARYMEASURE(12.5)`, never a bare
   * `12.5`. A bare number parses but resolves to a different SELECT branch (or
   * to none), which is why the branch is part of the parameter rather than
   * inferred from the number.
   */
  export type CostMeasureType =
    | 'IfcMonetaryMeasure'
    | 'IfcAreaMeasure' | 'IfcVolumeMeasure' | 'IfcLengthMeasure'
    | 'IfcMassMeasure' | 'IfcTimeMeasure' | 'IfcCountMeasure'
    | 'IfcNumericMeasure' | 'IfcRatioMeasure' | 'IfcReal' | 'IfcInteger';
}

// ── SDK relationship types ────────────────────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/sdk/src/types.ts

declare namespace BimSdk {
  /**
   * The related **objects** of an entity's structural relationships — never the
   * `IfcRel*` entities themselves:
   *
   * - `voids` — the `IfcOpeningElement`s that void this element
   *   (`IfcRelVoidsElement`, host → opening).
   * - `fills` — the `IfcOpeningElement` this element fills
   *   (`IfcRelFillsElement`, filler → opening).
   * - `groups` — the `IfcZone` / `IfcGroup` / `IfcSystem` it is assigned to.
   * - `connections` — the elements it is joined to.
   *
   * The field names are deliberately not EXPRESS names, and #2422 resolved to
   * keep them. IFC's own names for these traversals (`HasOpenings`, `FillsVoids`,
   * `HasAssignments`, `ConnectedTo` / `ConnectedFrom`) are INVERSE attributes
   * holding the `IfcRel*` entity, which is not what these arrays contain — so
   * "use the exact EXPRESS name" has no name to offer here. Renaming `voids` to
   * `openings` is not a fix either: `voids` **and** `fills` both hold
   * `IfcOpeningElement`s, and only the voids/fills pair — buildingSMART's own
   * vocabulary for the two directions — tells them apart. Pinned by
   * `packages/parser/test/relationship-field-semantics-2422.test.ts`.
   */
  export interface EntityRelationshipsData {
    voids: Array<{ id: number; name?: string; type: string }>;
    fills: Array<{ id: number; name?: string; type: string }>;
    groups: Array<{ id: number; name?: string; type?: string }>;
    connections: Array<{ id: number; name?: string; type: string }>;
    /** Every graph edge touching the entity, preserving its exact IfcRel* class.
     * Optional for third-party backends compiled against the pre-#4205 shape. */
    relations?: Array<{
      relationshipId: number;
      relationshipType: string;
      direction: 'forward' | 'inverse';
      entity: { id: number; name?: string; type: string };
    }>;
  }

  /** Project length, area and volume units derived from `IfcProject.UnitsInContext`. */
  export interface ProjectUnitsData {
    length: ProjectUnitData;
    area: ProjectUnitData;
    volume: ProjectUnitData;
  }

  /** Resolved project unit for one dimension, or `{ unresolved: true }` when the file's declaration cannot be read. */
  export type ProjectUnitData =
    | { symbol: string; siScale: number; unresolved?: false }
    | { symbol?: undefined; siScale?: undefined; unresolved: true };
}

// ── Bounded semantic rule evaluation types ────────────────────────────
//
// Extracted by the generator from the sources below — these declarations are
// the engine's own text, not a copy maintained in the generator:
//   packages/sandbox/src/semantic-rules.ts

declare namespace BimSemantic {
  export interface SemanticRuleRequest {
    /** Initial RDF inputs loaded in order into a disposable private graph. */
    inputs: SemanticRdfInput[];
    /** Ordered SPARQL CONSTRUCT rule operations. */
    operations?: SemanticRuleOperation[];
    /** Optional SHACL shapes document validated against the final graph. */
    shapes?: string;
    /** Format of `shapes` (default: `'turtle'`). */
    shapesFormat?: SemanticRdfFormat;
    /** Optional read-only SPARQL SELECT queries executed against the final graph. */
    queries?: SemanticSelectQuery[];
    /** Canonicalize `xsd:decimal` and `xsd:integer` lexical forms on load and construct. */
    canonicalizeNumbers?: boolean;
    /** Optional per-job resource caps (always clamped to host ceilings). */
    limits?: SemanticRuleLimits;
  }

  export interface SemanticRuleResult {
    inputTriples: number;
    graphTriples: number;
    operations: SemanticRuleStepResult[];
    findings: SemanticShaclFinding[];
    queries: SemanticQueryResult[];
    metrics: SemanticRuleMetrics;
  }

  export interface SemanticRdfInput {
    /** RDF document text (Turtle or N-Triples). */
    content: string;
    /** Serialization format (default: `'turtle'`). */
    format?: SemanticRdfFormat;
    /** Optional prefix used to skolemize blank nodes as `urn:skolem:<prefix>:<id>`. */
    skolemPrefix?: string;
  }

  export interface SemanticRuleOperation {
    /** Caller-defined operation identifier echoed in the result. */
    id: string;
    /** Read-only SPARQL CONSTRUCT query. */
    query: string;
    /** Optional skolemization prefix for constructed blank nodes (`urn:skolem:<prefix>:b<k>`). */
    skolemPrefix?: string;
    /** Insert newly constructed triples into the private graph (default: `true`). */
    accumulate?: boolean;
    /** Include N-Triples output in the step result (default: `'none'`). */
    returnTriples?: 'none' | 'added' | 'constructed';
  }

  export type SemanticRdfFormat = 'turtle' | 'ntriples';

  export interface SemanticSelectQuery {
    /** Caller-defined query identifier echoed in the result. */
    id: string;
    /** Read-only SPARQL SELECT query executed against the final private graph. */
    query: string;
  }

  export interface SemanticRuleLimits {
    /** Maximum total triples in the private graph (default 20 000, ceiling 50 000). */
    maxGraphTriples?: number;
    /** Maximum constructed triples per CONSTRUCT operation (default 1 000, ceiling 5 000). */
    maxOutputTriples?: number;
    /** Maximum serialized bytes per operation or SELECT result (default 262 144, ceiling 524 288). */
    maxOutputBytes?: number;
    /** Maximum rows returned per SELECT query (default 1 000, ceiling 5 000). */
    maxRows?: number;
    /** Maximum SHACL validation findings (default 500, ceiling 1 000). */
    maxFindings?: number;
    /** WebAssembly instruction and bulk-op fuel budget (default 1 000 000 000, ceiling 2 000 000 000). */
    fuelLimit?: number;
  }

  export interface SemanticRuleStepResult {
    id: string;
    constructed: number;
    added: number;
    durationMs: number;
    triples?: string;
  }

  export interface SemanticShaclFinding {
    focusNode: string;
    path?: string;
    value?: string;
    severity: 'Violation' | 'Warning' | 'Info';
    message?: string;
    sourceShape?: string;
    sourceConstraintComponent?: string;
  }

  export interface SemanticQueryResult {
    id: string;
    columns: string[];
    rows: Record<string, SemanticTerm>[];
    durationMs: number;
  }

  export interface SemanticRuleMetrics {
    durationMs: number;
    remainingFuel: number;
    wasmMemoryBytes: number;
  }

  export interface SemanticTerm {
    type: 'uri' | 'literal' | 'bnode';
    value: string;
    datatype?: string;
    'xml:lang'?: string;
  }
}
interface BimStructuralLoad {
  ExpressId: number; Type: string; Name?: string;
  Components: Record<string, number>;
  Configuration?: BimStructuralLoadConfiguration;
}
interface BimStructuralLoadConfiguration {
  Entries: Array<{ Value?: BimStructuralLoad; Dropped?: 'depth' | 'cycle' | 'budget' | 'invalid-reference' | 'unresolved' | 'unreadable'; Location?: number[] }>;
  Locations?: number[][]; Truncated: boolean;
}

// ── Sandbox globals ─────────────────────────────────────────────────────

/**
 * The sandbox `console`. Output is captured into the run result, not written
 * to the host console.
 *
 * These are the only methods QuickJS is given; there is no `console.table`,
 * and no `document`, `window` or `fetch` global at all.
 */
declare const console: {
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  info(...args: unknown[]): void;
};

// ── Namespace declarations ──────────────────────────────────────────────

declare const bim: {
  /** Model operations */
  model: {
    /** List loaded models */
    list(): BimModelInfo[];
    /** Get active model */
    active(): BimModelInfo | null;
    /** Get active model ID */
    activeId(): string | null;
    /** Get the project length, area and volume units (symbol and SI scale, or unresolved) for a model, defaulting to the active model. */
    units(modelId?: string): BimSdk.ProjectUnitsData | null;
    /** Get an element’s world-space axis-aligned bounds in IFC Z-up metres, or null when unavailable. */
    bounds(entity: BimEntity | BimEntity["ref"]): Promise<{ min: [number, number, number]; max: [number, number, number] } | null>;
    /** Load IFC content into the 3D viewer for preview */
    loadIfc(content: string, filename: string): void;
  };
  /** Query entities */
  query: {
    /** Get all entities */
    all(): BimEntity[];
    /** Filter by IFC type e.g. 'IfcWall' */
    byType(...types: string[]): BimEntity[];
    /** Entities matching the viewer's active advanced filter, or null if no filter is active */
    matchingActiveFilter(): BimEntity[] | null;
    /** Get entity by model ID and express ID */
    entity(modelId: string, expressId: number): BimEntity | null;
    /** Get all named string/enum attributes for an entity */
    attributes(entity: BimEntity): BimAttribute[];
    /** Get all IfcPropertySet data for an entity */
    properties(entity: BimEntity): BimPropertySet[];
    /** Get all IfcElementQuantity data for an entity */
    quantities(entity: BimEntity): BimQuantitySet[];
    /** Get a single property value from an entity */
    property(entity: BimEntity, psetName: string, propName: string): string | number | boolean | null;
    /** Get classification references for an entity */
    classifications(entity: BimEntity): BimClassification[];
    /** Get material assignment for an entity */
    materials(entity: BimEntity): BimMaterial | null;
    /** Get type-level property sets for an entity */
    typeProperties(entity: BimEntity): BimTypeProperties | null;
    /** Get linked document references for an entity */
    documents(entity: BimEntity): BimDocument[];
    /** Get structural relationship summary for an entity */
    relationships(entity: BimEntity): BimRelationships;
    /** Get a single quantity value from an entity */
    quantity(entity: BimEntity, qsetName: string, quantityName: string): number | null;
    /** Get related entities by IFC relationship type */
    related(entity: BimEntity, relType: string, direction: 'forward' | 'inverse'): BimEntity[];
    /** Get the spatial container of an entity */
    containedIn(entity: BimEntity): BimEntity | null;
    /** Get entities contained in a spatial container */
    contains(entity: BimEntity): BimEntity[];
    /** Get the parent aggregate of an entity */
    decomposedBy(entity: BimEntity): BimEntity | null;
    /** Get aggregated children of an entity */
    decomposes(entity: BimEntity): BimEntity[];
    /** Get the containing building storey of an entity */
    storey(entity: BimEntity): BimEntity | null;
    /** Get the spatial/aggregation path from project to entity */
    path(entity: BimEntity): BimEntity[];
    /** List all building storeys */
    storeys(): BimEntity[];
    /** Get the current viewer selection as entities */
    selection(): BimEntity[];
  };
  /** Viewer control */
  viewer: {
    /** Colorize entities e.g. '#ff0000' */
    colorize(entities: BimEntity[], color: string): void;
    /** Batch colorize with [{entities, color}] */
    colorizeAll(batches: Array<{ entities: BimEntity[]; color: string }>): void;
    /** Hide entities */
    hide(entities: BimEntity[]): void;
    /** Show entities */
    show(entities: BimEntity[]): void;
    /** Isolate entities */
    isolate(entities: BimEntity[]): void;
    /** Select entities */
    select(entities: BimEntity[]): void;
    /** Fly camera to entities */
    flyTo(entities: BimEntity[]): void;
    /** Reset colors. Omit entities to reset every color override; an empty list is a no-op; pass entities to reset only theirs. */
    resetColors(entities?: BimEntity[]): void;
    /** Reset all visibility */
    resetVisibility(): void;
  };
  /** Property editing */
  mutate: {
    /** Set an IfcPropertySet or quantity value (not a root IFC attribute) */
    setProperty(entity: unknown, psetName: string, propName: string, value: unknown): void;
    /** Set a root IFC attribute such as Name, Description, ObjectType, or Tag */
    setAttribute(entity: unknown, attrName: string, value: string): void;
    /** Delete a property */
    deleteProperty(entity: unknown, psetName: string, propName: string): void;
    /** Undo last mutation */
    undo(modelId: string): void;
    /** Redo undone mutation */
    redo(modelId: string): void;
  };
  /** Document-level edits — add, remove, and edit positional STEP arguments on entities of a parsed model */
  store: {
    /** Inject a new entity into the active model. Returns an EntityRef for the freshly-allocated expressId. */
    addEntity(modelId: string, def: { type: string; attributes: unknown[] }): { modelId: string; expressId: number };
    /** Remove an entity. Tombstones existing entities; forgets overlay-only ones. Returns false if the id is unknown. */
    removeEntity(entity: { modelId: string; expressId: number }): boolean;
    /** Remove an entity together with its decomposed parts (IfcRelAggregates/IfcRelNests) as one atomic step (single undo/redo in the viewer). Shared parts stay in `kept`. Refuses spatial elements, cycles, hostless kept features, and IFCX/tabular models. Pass `{ preview: true }` to inspect without changing the model. */
    removeWithParts(entity: { modelId: string; expressId: number }, options?: { preview?: boolean }): { removed: { modelId: string; expressId: number }[]; kept: { ref: { modelId: string; expressId: number }; reason: string }[]; preview: boolean };
    /** Edit a non-IfcRoot attribute by zero-based STEP argument index (e.g. IfcRectangleProfileDef.XDim is index 3). */
    setPositionalAttribute(entity: { modelId: string; expressId: number }, index: number, value: unknown): void;
    /** Add an IfcColumn to a parsed model anchored to an existing IfcBuildingStorey. Returns the new column entity ref. */
    addColumn(modelId: string, storeyExpressId: number, params: BimCreate.ColumnInStoreParams | BimCreate.ProfiledColumnInStoreParams): { modelId: string; expressId: number };
    /** Add an IfcWall from Start to End anchored to an IfcBuildingStorey. Returns the new wall entity ref, with notices for skipped implicit joins. */
    addWall(modelId: string, storeyExpressId: number, params: { Start: [number, number, number]; End: [number, number, number]; Thickness: number; Height: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number; notices?: string[] };
    /** Add an IfcSlab anchored to an IfcBuildingStorey. Two modes: rectangle (Position + Width + Depth) or polygon (OuterCurve = Array<[x, y]> with ≥3 points). */
    addSlab(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number };
    /** Add an IfcBeam from Start to End with a centred rectangular or canonical parameterised cross-section. */
    addBeam(modelId: string, storeyExpressId: number, params: BimCreate.BeamInStoreParams | BimCreate.ProfiledBeamInStoreParams): { modelId: string; expressId: number };
    /** Add a free-standing IfcDoor anchored to an IfcBuildingStorey. */
    addDoor(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Height: number; FrameThickness?: number; PredefinedType?: string; OperationType?: string; UserDefinedOperationType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number };
    /** Add a free-standing IfcWindow anchored to an IfcBuildingStorey. */
    addWindow(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Height: number; FrameThickness?: number; PredefinedType?: string; PartitioningType?: string; UserDefinedPartitioningType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number };
    /** Add an IfcSpace (room) — rectangle or polygon footprint extruded by Height. Aggregated under the storey via IfcRelAggregates. */
    addSpace(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Depth: number; Height: number; Profile?: "rectangle"; Name?: string; LongName?: string; Description?: string; ObjectType?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Height: number; Name?: string; LongName?: string; Description?: string; ObjectType?: string }): { modelId: string; expressId: number };
    /** Add an IfcRoof. Rectangle or polygon; flat unless EdgeSlopes/Overhang are given, then a roof by footprint: EdgeSlopes[i] (radians, 0 = gable end) slopes the edge from point i to point i+1, Overhang (metres) carries every edge out. Hip, gable, mono-pitch and L-shaped roofs. */
    addRoof(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; EdgeSlopes?: number[]; Overhang?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; EdgeSlopes?: number[]; Overhang?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number };
    /** Add an IfcPlate (thin flat element). Two modes: rectangle or polygon. */
    addPlate(modelId: string, storeyExpressId: number, params: { Position: [number, number, number]; Width: number; Depth: number; Thickness: number; Profile?: "rectangle"; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string } | { Profile: "polygon"; OuterCurve: Array<[number, number]>; Position?: [number, number, number]; Thickness: number; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string }): { modelId: string; expressId: number };
    /** Add an IfcMember (generic structural — brace, post, strut) from Start to End with a rectangular or canonical parameterised cross-section. */
    addMember(modelId: string, storeyExpressId: number, params: BimCreate.MemberInStoreParams | BimCreate.ProfiledMemberInStoreParams): { modelId: string; expressId: number };
    /** Mirror upright products about a storey-local XY axis, in place or as copies. Hosted cuts remain hosted; door handedness flips. Grids are refused atomically. */
    mirrorElements(modelId: string, ids: readonly number[], params: BimCreate.MirrorElementsParams): { modelId: string; expressId: number }[];
    /** Create or reuse an IfcClassification of the same name and edition, plus its reference; optionally associate objects. */
    addClassification(modelId: string, params: BimCreate.ClassificationInStoreParams): { modelId: string; expressId: number };
    /** Associate objects with an existing IfcClassification or IfcClassificationReference, preserving other classifications. */
    assignClassification(modelId: string, classificationId: number, objects: readonly number[]): { modelId: string; expressId: number };
    /** Align real native mesh edges or centres in one storey workplane. Fresh geometry and an atomic transaction preserve hosted cuts, joined neighbours and one Undo. */
    alignElements(modelId: string, reference: number, targets: readonly number[], mode: BimCreate.AlignMode): Promise<{ modelId: string; expressId: number }[]>;
    /** Join two straight walls in the same placement frame through IfcRelConnectsPathElements. Uses the Model workspace core, preserving readable hosted openings and refusing a cut stranded by a joined end face. */
    joinWalls(modelId: string, aExpressId: number, bExpressId: number, options?: BimCreate.WallJoinApplyOptions): { modelId: string; expressId: number };
    /** Cut an IfcOpeningElement (IfcRelVoidsElement) into an existing IfcWall or IfcSlab. Metres, in the host placement frame. */
    addOpening(modelId: string, hostExpressId: number, params: { Offset: number; Sill?: number; Width: number; Height: number; CutDepth?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string; GlobalId?: string } | { Position: [number, number]; Width: number; Depth: number; CutDepth?: number; Name?: string; Description?: string; ObjectType?: string; Tag?: string; GlobalId?: string }): { modelId: string; expressId: number };
    /** Add an IfcDoor filling a new opening in an existing IfcWall (IfcRelFillsElement). Offset is along the wall axis to the door centre. */
    addHostedDoor(modelId: string, hostExpressId: number, params: { Offset: number; Width: number; Height: number; CutDepth?: number; FrameThickness?: number; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string; GlobalId?: string; Sill?: number; OperationType?: string; UserDefinedOperationType?: string }): { modelId: string; expressId: number };
    /** Add an IfcWindow filling a new opening in an existing IfcWall (IfcRelFillsElement). Sill is the bottom edge height. */
    addHostedWindow(modelId: string, hostExpressId: number, params: { Offset: number; Width: number; Height: number; CutDepth?: number; FrameThickness?: number; PredefinedType?: string; Name?: string; Description?: string; ObjectType?: string; Tag?: string; GlobalId?: string; Sill: number; PartitioningType?: string; UserDefinedPartitioningType?: string }): { modelId: string; expressId: number };
    /** Add an IfcElementType subtype (Type: 'IfcWallType', 'IfcDoorType', ...), laid out for the model's schema. Enum values without dots. */
    addElementType(modelId: string, params: { Type: string; Name: string; Description?: string; ApplicableOccurrence?: string; Tag?: string; ElementType?: string; PredefinedType?: string; OperationType?: string; UserDefinedOperationType?: string; PartitioningType?: string; UserDefinedPartitioningType?: string; ParameterTakesPrecedence?: boolean; GlobalId?: string }): { modelId: string; expressId: number };
    /** Type objects via IfcRelDefinesByType; an object already typed moves to this type. Returns the relationship. */
    assignType(modelId: string, typeExpressId: number, objectExpressIds: number[]): { modelId: string; expressId: number };
    /** Add an IfcMaterial. */
    addMaterial(modelId: string, params: { Name: string; Description?: string; Category?: string }): { modelId: string; expressId: number };
    /** Add an IfcMaterialLayerSet with one IfcMaterialLayer per entry (LayerThickness in metres). */
    addMaterialLayerSet(modelId: string, params: { MaterialLayers: { Material?: number; LayerThickness: number; IsVentilated?: boolean; Name?: string; Description?: string; Category?: string; Priority?: number }[]; LayerSetName?: string; Description?: string }): { modelId: string; expressId: number };
    /** Add an IfcMaterialLayerSetUsage (default AXIS2 / POSITIVE; OffsetFromReferenceLine in metres). */
    addMaterialLayerSetUsage(modelId: string, params: { ForLayerSet: number; LayerSetDirection?: 'AXIS1' | 'AXIS2' | 'AXIS3'; DirectionSense?: 'POSITIVE' | 'NEGATIVE'; OffsetFromReferenceLine: number; ReferenceExtent?: number }): { modelId: string; expressId: number };
    /** Associate a material with objects via IfcRelAssociatesMaterial, replacing their previous one. Returns the relationship. */
    assignMaterial(modelId: string, materialExpressId: number, objectExpressIds: number[]): { modelId: string; expressId: number };
    /** Change a roof by footprint (addRoof with EdgeSlopes/Overhang): one edge's slope, every slope (radians, 0 = gable end), Overhang or Thickness (metres). Rebuilds its planes as one undoable edit; a refusal writes nothing. */
    editRoof(ref: { modelId: string; expressId: number }, patch: { EdgeSlopes?: number[]; Edge?: { Index: number; Slope: number }; Overhang?: number; Thickness?: number }): { modelId: string; expressId: number };
    /** List the live storeys of a model, highest first, with elevation (m), floor-to-floor height to the storey above in the same building (m, null for the top) and element count. */
    listStoreyLevels(modelId: string): BimCreate.StoreySummary[];
    /** The default Name, Elevation and floor-to-floor height for a new storey above or below a storey, from its neighbours. Writes nothing. */
    suggestStorey(modelId: string, referenceStoreyId: number, side: 'above' | 'below'): BimCreate.StoreySuggestion;
    /** Add an IfcBuildingStorey aggregated under its building and placed like its neighbours. Refused (nothing written) for an empty name or an elevation another storey of that building occupies. One Undo. */
    addStorey(modelId: string, params: BimCreate.AddStoreyParams): { modelId: string; expressId: number };
    /** Rename a storey (IfcRoot.Name). One Undo. */
    renameStorey(ref: { modelId: string; expressId: number }, Name: string): { modelId: string; expressId: number };
    /** Dry run of editStorey: the storeys and elements that would move, the walls that resize and the stairs that refit, every refusal and the notices for elements left as they are. Writes nothing. */
    planStoreyEdit(modelId: string, edit: BimCreate.StoreyLevelEdit): BimCreate.StoreyLevelPlan;
    /** { kind: "elevation", storeyId, Elevation } moves that storey only; { kind: "floorHeight", storeyId, Height } shifts every storey above in its building by the same amount. Geometry follows (contents move, attached walls resize, stairs refit); refused with nothing written when planStoreyEdit reports a refusal, or when `expected` (a planStoreyEdit result) no longer matches the model. One Undo. */
    editStorey(modelId: string, edit: BimCreate.StoreyLevelEdit, expected?: BimCreate.StoreyLevelPlan): { modelId: string; expressId: number }[];
    /** Dry run of deleteStorey: what the storey holds and any refusal. Writes nothing. */
    planStoreyDelete(ref: { modelId: string; expressId: number }, mode: BimCreate.StoreyDeleteMode): BimCreate.StoreyDeletePlan;
    /** Delete a storey without orphaning anything: { kind: "empty" } (refused while it holds elements), { kind: "move", targetStoreyId } or { kind: "deleteContents" }. Pass the planStoreyDelete result as `expected` so contents added since are refused, not deleted. A model keeps one storey. One Undo. */
    deleteStorey(ref: { modelId: string; expressId: number }, mode: BimCreate.StoreyDeleteMode, expected?: BimCreate.StoreyDeletePlan): { modelId: string; expressId: number }[];
    /** Add an IfcCostSchedule to a parsed model. */
    addCostSchedule(modelId: string, params: BimCost.CostScheduleParams): { modelId: string; expressId: number };
    /** Add an IfcCostItem to a parsed model. */
    addCostItem(modelId: string, params: BimCost.CostItemParams): { modelId: string; expressId: number };
    /** Add an IfcCostValue to a parsed model. */
    addCostValue(modelId: string, params: BimCost.CostValueParams): { modelId: string; expressId: number };
    /** Add an IfcCostQuantity to a parsed model. */
    addCostQuantity(modelId: string, params: BimCost.CostQuantityParams): { modelId: string; expressId: number };
    /** Create or update the loaded-model cost relationship for nestCostItems. */
    nestCostItems(modelId: string, parentExpressId: number, childExpressIds: number[]): { modelId: string; expressId: number };
    /** Create or update the loaded-model cost relationship for assignCostItemsToSchedule. */
    assignCostItemsToSchedule(modelId: string, scheduleExpressId: number, itemExpressIds: number[]): { modelId: string; expressId: number };
    /** Create or update the loaded-model cost relationship for assignToCostItem. */
    assignToCostItem(modelId: string, costItemExpressId: number, objectExpressIds: number[]): { modelId: string; expressId: number };
    /** Replace an IfcCostItem CostValues list; pass [] to clear it. */
    setCostItemValues(modelId: string, itemExpressId: number, valueExpressIds: number[]): void;
    /** Safely remove an IfcCostSchedule, IfcCostItem, or IfcCostValue from a parsed model. */
    removeCostEntity(modelId: string, expressId: number, options?: { detach?: boolean }): void;
    /** Read the current exact IfcGroup and complete membership from its loaded source. */
    readGroup(target: BimGroup.GroupStoreIdentity): BimGroup.GroupStoreSnapshot;
    /** Create an exact IfcGroup with explicit source-pinned RelatedObjects in one native edit. */
    addGroup(modelId: string, params: BimGroup.GroupStoreCreateParams): BimGroup.GroupStoreIdentity;
    /** Preserve current group identity and replace its entire membership after verifying a complete current snapshot. */
    updateGroup(expected: BimGroup.GroupStoreSnapshot, patch: BimGroup.GroupStorePatch): BimGroup.GroupStoreIdentity;
    /** Remove an exact IfcGroup and its membership edges while preserving members; protected dependencies refuse the edit. */
    removeGroup(expected: BimGroup.GroupStoreSnapshot): void;
  };
  /** Lens visualization */
  lens: {
    /** Get built-in lens presets */
    presets(): unknown[];
  };
  /** IFC creation from scratch */
  create: {
    /** Create a new IFC project. Returns a creator handle (number). */
    project(params: { Name?: string; Description?: string; Schema?: string; LengthUnit?: string; Currency?: string; Author?: string; Organization?: string }): number;
    /** Generate the IFC STEP file content. Returns { content, entities, stats }. */
    toIfc(handle: number): { content: string; entities: Array<{ expressId: number; type: string; Name?: string }>; stats: { entityCount: number; fileSize: number } };
    /** Assign a named colour to an element. Call before toIfc(). */
    setColor(handle: number, elementId: number, name: string, rgb: unknown): void;
    /** Create an IfcWorkSchedule. Returns schedule expressId. */
    addIfcWorkSchedule(handle: number, params: { Name: string; StartTime: string; FinishTime?: string; CreationDate?: string; Description?: string; Identification?: string; Purpose?: string; Duration?: string; TotalFloat?: string; PredefinedType?: 'ACTUAL' | 'BASELINE' | 'PLANNED' | 'USERDEFINED' | 'NOTDEFINED' }): number;
    /** Create an IfcWorkPlan (groups multiple schedules). Returns plan expressId. */
    addIfcWorkPlan(handle: number, params: { Name: string; StartTime: string; FinishTime?: string; CreationDate?: string; Description?: string; Identification?: string; Purpose?: string; Duration?: string; PredefinedType?: 'ACTUAL' | 'BASELINE' | 'PLANNED' | 'USERDEFINED' | 'NOTDEFINED' }): number;
    /** Create an IfcWorkCalendar (working / non-working time calendar). Returns calendar expressId. */
    addIfcWorkCalendar(handle: number, params: { Name: string; Description?: string; ObjectType?: string; Identification?: string; PredefinedType?: 'FIRSTSHIFT' | 'SECONDSHIFT' | 'THIRDSHIFT' | 'USERDEFINED' | 'NOTDEFINED'; WorkingTimes?: { Name?: string; DataOrigin?: string; UserDefinedDataOrigin?: string; Start?: string; Finish?: string; RecurrencePattern?: { RecurrenceType: 'DAILY' | 'WEEKLY' | 'MONTHLY_BY_DAY_OF_MONTH' | 'MONTHLY_BY_POSITION' | 'BY_DAY_COUNT' | 'BY_WEEKDAY_COUNT' | 'YEARLY_BY_DAY_OF_MONTH' | 'YEARLY_BY_POSITION'; DayComponent?: number[]; WeekdayComponent?: number[]; MonthComponent?: number[]; Position?: number; Interval?: number; Occurrences?: number; TimePeriods?: { StartTime: string; EndTime: string }[] } }[]; ExceptionTimes?: { Name?: string; DataOrigin?: string; UserDefinedDataOrigin?: string; Start?: string; Finish?: string; RecurrencePattern?: { RecurrenceType: 'DAILY' | 'WEEKLY' | 'MONTHLY_BY_DAY_OF_MONTH' | 'MONTHLY_BY_POSITION' | 'BY_DAY_COUNT' | 'BY_WEEKDAY_COUNT' | 'YEARLY_BY_DAY_OF_MONTH' | 'YEARLY_BY_POSITION'; DayComponent?: number[]; WeekdayComponent?: number[]; MonthComponent?: number[]; Position?: number; Interval?: number; Occurrences?: number; TimePeriods?: { StartTime: string; EndTime: string }[] } }[] }): number;
    /** Create an IfcTask. Provide ScheduleStart + ScheduleFinish (or ScheduleDuration) for time fields. Returns task expressId. */
    addIfcTask(handle: number, params: { Name: string; Description?: string; Identification?: string; LongDescription?: string; Status?: string; WorkMethod?: string; IsMilestone?: boolean; Priority?: number; ObjectType?: string; ScheduleStart?: string; ScheduleFinish?: string; ScheduleDuration?: string; ActualStart?: string; ActualFinish?: string; ActualDuration?: string; EarlyStart?: string; EarlyFinish?: string; LateStart?: string; LateFinish?: string; FreeFloat?: string; TotalFloat?: string; IsCritical?: boolean; DurationType?: 'WORKTIME' | 'ELAPSEDTIME' | 'NOTDEFINED'; Completion?: number; PredefinedType?: 'ATTENDANCE' | 'CONSTRUCTION' | 'DEMOLITION' | 'DISMANTLE' | 'DISPOSAL' | 'INSTALLATION' | 'LOGISTIC' | 'MAINTENANCE' | 'MOVE' | 'OPERATION' | 'REMOVAL' | 'RENOVATION' | 'USERDEFINED' | 'NOTDEFINED' | 'ADJUSTMENT' | 'CALIBRATION' | 'EMERGENCY' | 'INSPECTION' | 'SAFETY' | 'SHUTDOWN' | 'STARTUP' | 'TESTING' | 'TROUBLESHOOTING' }): number;
    /** Link predecessor → successor tasks via IfcRelSequence. Returns relationship expressId. */
    addIfcRelSequence(handle: number, predecessorTaskId: number, successorTaskId: number, params: { SequenceType?: 'START_START' | 'START_FINISH' | 'FINISH_START' | 'FINISH_FINISH' | 'USERDEFINED' | 'NOTDEFINED'; TimeLag?: string; LagDurationType?: 'WORKTIME' | 'ELAPSEDTIME' | 'NOTDEFINED'; UserDefinedSequenceType?: string }): number;
    /** Canonical IfcRelAssignsToControl — bind IfcObjectDefinitions (tasks or sub-schedules) to an IfcControl (IfcWorkSchedule/IfcWorkPlan). Returns relationship expressId. */
    addIfcRelAssignsToControl(handle: number, relatingControlId: number, relatedObjectIds: number[]): number;
    /** Canonical IfcRelAssignsToProcess — bind products to an IfcProcess (task). Drives the 4D Gantt animation. Returns relationship expressId. */
    addIfcRelAssignsToProcess(handle: number, relatingProcessId: number, relatedObjectIds: number[]): number;
    /** Canonical IfcRelNests — nest child objects under a parent (task WBS hierarchy). Returns relationship expressId. */
    addIfcRelNests(handle: number, relatingObjectId: number, relatedObjectIds: number[]): number;
    /** Ergonomic alias for addIfcRelAssignsToControl — assign tasks to a work schedule. Returns relationship expressId. */
    assignTasksToWorkSchedule(handle: number, scheduleId: number, taskIds: number[]): number;
    /** Ergonomic alias for addIfcRelAssignsToControl — attach work schedules to a parent IfcWorkPlan. Returns relationship expressId. */
    assignSchedulesToWorkPlan(handle: number, planId: number, scheduleIds: number[]): number;
    /** Ergonomic alias for addIfcRelAssignsToControl — assign an IfcWorkCalendar to tasks (or to work schedules). Returns relationship expressId. */
    assignCalendarToTasks(handle: number, calendarId: number, taskIds: number[]): number;
    /** Ergonomic alias for addIfcRelAssignsToProcess — bind products to a task. Returns relationship expressId. */
    assignProductsToTask(handle: number, taskId: number, productIds: number[]): number;
    /** Ergonomic alias for addIfcRelNests — nest child tasks under a summary parent. Returns relationship expressId. */
    nestTasks(handle: number, parentTaskId: number, childTaskIds: number[]): number;
    /** Create an IfcCostSchedule (IFC4 / IFC4X3 only). Returns schedule expressId. */
    addIfcCostSchedule(handle: number, params: { Name: string; Description?: string; ObjectType?: string; Identification?: string; PredefinedType?: 'BUDGET' | 'COSTPLAN' | 'ESTIMATE' | 'TENDER' | 'PRICEDBILLOFQUANTITIES' | 'UNPRICEDBILLOFQUANTITIES' | 'SCHEDULEOFRATES' | 'USERDEFINED' | 'NOTDEFINED'; Status?: string; SubmittedOn?: string; UpdateDate?: string }): number;
    /** Create an IfcCostItem (IFC4 / IFC4X3 only). Returns cost item expressId. */
    addIfcCostItem(handle: number, params: { Name: string; Description?: string; ObjectType?: string; Identification?: string; PredefinedType?: 'USERDEFINED' | 'NOTDEFINED'; CostValues?: number[]; CostQuantities?: number[] }): number;
    /** Create an IfcCostValue (IFC4 / IFC4X3 only). Returns cost value expressId. */
    addIfcCostValue(handle: number, params: { Name?: string; Description?: string; AppliedValue?: { Type: 'IfcMonetaryMeasure' | 'IfcAreaMeasure' | 'IfcVolumeMeasure' | 'IfcLengthMeasure' | 'IfcMassMeasure' | 'IfcTimeMeasure' | 'IfcCountMeasure' | 'IfcNumericMeasure' | 'IfcRatioMeasure' | 'IfcReal' | 'IfcInteger'; Value: number }; AppliedValueRef?: number; UnitBasis?: number; ApplicableDate?: string; FixedUntilDate?: string; Category?: string; Condition?: string; ArithmeticOperator?: 'ADD' | 'DIVIDE' | 'MODULO' | 'MULTIPLY' | 'SUBTRACT'; Components?: number[] }): number;
    /** Create an IfcSIUnit for use as a quantity or measure unit. Returns unit expressId. */
    addIfcSIUnit(handle: number, params: { UnitType: 'LENGTHUNIT' | 'AREAUNIT' | 'VOLUMEUNIT' | 'MASSUNIT' | 'TIMEUNIT'; Prefix?: string; Name: string }): number;
    /** Create an IfcPhysicalSimpleQuantity for IfcCostItem.CostQuantities. Returns quantity expressId. */
    addIfcPhysicalQuantity(handle: number, params: { Kind: 'IfcQuantityLength' | 'IfcQuantityArea' | 'IfcQuantityVolume' | 'IfcQuantityWeight' | 'IfcQuantityTime' | 'IfcQuantityCount' | 'IfcQuantityNumber'; Name: string; Value: number; Description?: string; Unit?: number; Formula?: string }): number;
    /** Create an IfcMonetaryUnit for a currency code. Returns unit expressId. */
    addIfcMonetaryUnit(handle: number, currency: string): number;
    /** Create an IfcMeasureWithUnit (a typed value paired with a unit). Returns its expressId. */
    addIfcMeasureWithUnit(handle: number, value: { Type: 'IfcMonetaryMeasure' | 'IfcAreaMeasure' | 'IfcVolumeMeasure' | 'IfcLengthMeasure' | 'IfcMassMeasure' | 'IfcTimeMeasure' | 'IfcCountMeasure' | 'IfcNumericMeasure' | 'IfcRatioMeasure' | 'IfcReal' | 'IfcInteger'; Value: number }, unitId: number): number;
    /** Assign cost items to an IfcCostSchedule. Returns relationship expressId. */
    assignCostItemsToSchedule(handle: number, scheduleId: number, costItemIds: number[]): number;
    /** Assign cost items to the product they price. Returns relationship expressId. */
    assignCostItemsToProduct(handle: number, productId: number, costItemIds: number[]): number;
    /** Assign tasks to a cost item (an IfcCostItem is an IfcControl). Returns relationship expressId. */
    assignTasksToCostItem(handle: number, costItemId: number, taskIds: number[]): number;
    /** Nest child cost items under a parent (IfcRelNests). Returns relationship expressId. */
    nestCostItems(handle: number, parentCostItemId: number, childCostItemIds: number[]): number;
    /** Canonical IfcRelAssignsToProduct. Prefer assignCostItemsToProduct. */
    addIfcRelAssignsToProduct(handle: number, relatingProductId: number, relatedObjectIds: number[]): number;
    /** Create an IFC product a storey can hold (element, other product or IfcSpace; groups and other spatial elements throw) extruded along a Start→End axis. Returns expressId. */
    addAxisElement(handle: number, storeyId: number, params: unknown): number;
    /** Create an IFC product a storey can hold (element, other product or IfcSpace; groups and other spatial elements throw) with a profile at a placement. Returns expressId. */
    addElement(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcBeam. Returns expressId. */
    addIfcBeam(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcBuildingElementProxy. Returns expressId. */
    addIfcBuildingElementProxy(handle: number, storeyId: number, params: unknown): number;
    /** Add a building storey. Returns storey expressId. */
    addIfcBuildingStorey(handle: number, params: unknown): number;
    /** Add IfcCircularColumn. Returns expressId. */
    addIfcCircularColumn(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcColumn. Returns expressId. */
    addIfcColumn(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcCurtainWall. Returns expressId. */
    addIfcCurtainWall(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcDoor. Returns expressId. */
    addIfcDoor(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcElementQuantity. Returns expressId. */
    addIfcElementQuantity(handle: number, elementId: number, params: unknown): number;
    /** Add IfcFooting. Returns expressId. */
    addIfcFooting(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcFurnishingElement. Returns expressId. */
    addIfcFurnishingElement(handle: number, storeyId: number, params: unknown): number;
    /** Add a dual-pitch gable roof. `Slope` is in radians. Returns roof expressId. */
    addIfcGableRoof(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcHollowCircularColumn. Returns expressId. */
    addIfcHollowCircularColumn(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcIShapeBeam. Returns expressId. */
    addIfcIShapeBeam(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcLShapeMember. Returns expressId. */
    addIfcLShapeMember(handle: number, storeyId: number, params: unknown): number;
    /** Associate a material with an element via IfcRelAssociatesMaterial (deferred to toIfc). Returns nothing. */
    addIfcMaterial(handle: number, elementId: number, params: unknown): void;
    /** Add IfcMember. Returns expressId. */
    addIfcMember(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcPile. Returns expressId. */
    addIfcPile(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcPlate. Returns expressId. */
    addIfcPlate(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcPropertySet. Returns expressId. */
    addIfcPropertySet(handle: number, elementId: number, params: unknown): number;
    /** Add IfcRailing. Returns expressId. */
    addIfcRailing(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcRamp. Returns expressId. */
    addIfcRamp(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcRectangleHollowBeam. Returns expressId. */
    addIfcRectangleHollowBeam(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcRoof. Returns expressId. */
    addIfcRoof(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcSlab. Returns expressId. */
    addIfcSlab(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcSpace. Returns expressId. */
    addIfcSpace(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcStair. Returns expressId. */
    addIfcStair(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcTShapeMember. Returns expressId. */
    addIfcTShapeMember(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcUShapeMember. Returns expressId. */
    addIfcUShapeMember(handle: number, storeyId: number, params: unknown): number;
    /** Add IfcWall. Returns expressId. */
    addIfcWall(handle: number, storeyId: number, params: unknown): number;
    /** Add a door hosted in a wall opening. Position is wall-local [alongWall, 0, baseHeight]. Returns door expressId. */
    addIfcWallDoor(handle: number, wallId: number, params: unknown): number;
    /** Add a window hosted in a wall opening. Position is wall-local [alongWall, 0, sillHeight]. Returns window expressId. */
    addIfcWallWindow(handle: number, wallId: number, params: unknown): number;
    /** Add IfcWindow. Returns expressId. */
    addIfcWindow(handle: number, storeyId: number, params: unknown): number;
    /** Create a profile from a ProfileDef union. Returns profile ID. */
    createProfile(handle: number, profile: unknown): number;
    /** Get the world placement ID for use with addLocalPlacement. */
    getWorldPlacementId(handle: number): number;
  };
  /** Uploaded file attachments */
  files: {
    /** List uploaded file attachments available to scripts */
    list(): BimFileAttachment[];
    /** Get raw text content for an uploaded attachment by file name */
    text(name: string): string | null;
    /** Get parsed CSV/TSV rows for an uploaded attachment by file name */
    csv(name: string): Record<string, string>[] | null;
    /** Get parsed CSV column names for an uploaded attachment by file name */
    csvColumns(name: string): string[];
  };
  /** 4D / IFC construction schedule reader (IfcTask, IfcWorkSchedule, IfcRelSequence, IfcWorkCalendar) */
  schedule: {
    /** Full schedule extraction — tasks, dependencies, work schedules, and work calendars. */
    data(modelId?: string): { HasSchedule: boolean; WorkSchedules: Array<{ GlobalId: string; ExpressId: number; Name: string; Description?: string; Identification?: string; CreationDate?: string; StartTime?: string; FinishTime?: string; Purpose?: string; Duration?: string; PredefinedType?: string; Kind: 'WorkSchedule' | 'WorkPlan'; TaskGlobalIds: string[]; CalendarGlobalIds?: string[] }>; Tasks: Array<{ GlobalId: string; ExpressId: number; Name: string; Description?: string; ObjectType?: string; Identification?: string; LongDescription?: string; Status?: string; WorkMethod?: string; IsMilestone: boolean; Priority?: number; PredefinedType?: string; ParentTaskGlobalId?: string; ChildTaskGlobalIds: string[]; AssignedProductExpressIds: number[]; AssignedProductGlobalIds: string[]; OutputProductExpressIds?: number[]; OutputProductGlobalIds?: string[]; ControllingScheduleGlobalIds: string[]; CalendarGlobalIds?: string[]; TaskTime?: { ScheduleStart?: string; ScheduleFinish?: string; ScheduleDuration?: string; ActualStart?: string; ActualFinish?: string; ActualDuration?: string; EarlyStart?: string; EarlyFinish?: string; LateStart?: string; LateFinish?: string; FreeFloat?: string; TotalFloat?: string; RemainingTime?: string; StatusTime?: string; IsCritical?: boolean; Completion?: number; DurationType?: 'WORKTIME' | 'ELAPSEDTIME' | 'NOTDEFINED' } }>; Sequences: Array<{ RelatingProcessGlobalId: string; RelatedProcessGlobalId: string; SequenceType: 'START_START' | 'START_FINISH' | 'FINISH_START' | 'FINISH_FINISH' | 'USERDEFINED' | 'NOTDEFINED'; UserDefinedSequenceType?: string; TimeLagSeconds?: number; TimeLagDuration?: string }>; WorkCalendars: Array<{ GlobalId: string; ExpressId: number; Name: string; Description?: string; ObjectType?: string; Identification?: string; PredefinedType?: string; WorkingTimes: Array<{ Name?: string; DataOrigin?: string; UserDefinedDataOrigin?: string; Start?: string; Finish?: string; RecurrencePattern?: { RecurrenceType?: string; DayComponent: number[]; WeekdayComponent: number[]; MonthComponent: number[]; Position?: number; Interval?: number; Occurrences?: number; TimePeriods: { Start: string; End: string }[] } }>; ExceptionTimes: Array<{ Name?: string; DataOrigin?: string; UserDefinedDataOrigin?: string; Start?: string; Finish?: string; RecurrencePattern?: { RecurrenceType?: string; DayComponent: number[]; WeekdayComponent: number[]; MonthComponent: number[]; Position?: number; Interval?: number; Occurrences?: number; TimePeriods: { Start: string; End: string }[] } }> }> };
    /** All IfcTask entities with their times and assigned products. */
    tasks(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Name: string; Description?: string; ObjectType?: string; Identification?: string; LongDescription?: string; Status?: string; WorkMethod?: string; IsMilestone: boolean; Priority?: number; PredefinedType?: string; ParentTaskGlobalId?: string; ChildTaskGlobalIds: string[]; AssignedProductExpressIds: number[]; AssignedProductGlobalIds: string[]; OutputProductExpressIds?: number[]; OutputProductGlobalIds?: string[]; ControllingScheduleGlobalIds: string[]; CalendarGlobalIds?: string[]; TaskTime?: { ScheduleStart?: string; ScheduleFinish?: string; ScheduleDuration?: string; ActualStart?: string; ActualFinish?: string; ActualDuration?: string; EarlyStart?: string; EarlyFinish?: string; LateStart?: string; LateFinish?: string; FreeFloat?: string; TotalFloat?: string; RemainingTime?: string; StatusTime?: string; IsCritical?: boolean; Completion?: number; DurationType?: 'WORKTIME' | 'ELAPSEDTIME' | 'NOTDEFINED' } }>;
    /** All IfcWorkSchedule and IfcWorkPlan containers. */
    workSchedules(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Name: string; Description?: string; Identification?: string; CreationDate?: string; StartTime?: string; FinishTime?: string; Purpose?: string; Duration?: string; PredefinedType?: string; Kind: 'WorkSchedule' | 'WorkPlan'; TaskGlobalIds: string[]; CalendarGlobalIds?: string[] }>;
    /** All IfcRelSequence dependency edges (FS/SS/FF/SF, with optional IfcLagTime). */
    sequences(modelId?: string): Array<{ RelatingProcessGlobalId: string; RelatedProcessGlobalId: string; SequenceType: 'START_START' | 'START_FINISH' | 'FINISH_START' | 'FINISH_FINISH' | 'USERDEFINED' | 'NOTDEFINED'; UserDefinedSequenceType?: string; TimeLagSeconds?: number; TimeLagDuration?: string }>;
  };
  /** Structural analysis reader (IfcStructuralAnalysisModel, members, connections, activities, load/result groups) */
  structural: {
    /** Full structural extraction — analysis models, members, connections, activities, load groups, result groups. */
    data(modelId?: string): { HasStructural: boolean; LoadsTruncated: boolean; AnalysisModels: Array<{ GlobalId: string; ExpressId: number; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; LoadGroupGlobalIds: string[]; ResultGroupGlobalIds: string[]; ItemGlobalIds: string[] }>; Members: Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; Thickness?: number; ConnectionGlobalIds: string[]; ActivityGlobalIds: string[]; AnalysisModelGlobalIds: string[] }>; Connections: Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; MemberGlobalIds: string[]; ActivityGlobalIds: string[]; AnalysisModelGlobalIds: string[]; AppliedCondition?: { ExpressId: number; Type: string; Name?: string; Components: Record<string, number | boolean> } }>; Activities: Array<{ GlobalId: string; ExpressId: number; Type: string; Kind: 'Action' | 'Reaction' | 'Unknown'; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; GlobalOrLocal?: string; DestabilizingLoad?: boolean; AppliesToGlobalId?: string; GroupGlobalIds: string[]; AppliedLoad?: BimStructuralLoad }>; LoadGroups: Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; ActionType?: string; ActionSource?: string; Coefficient?: number; Purpose?: string; SelfWeightCoefficients?: number[]; ActivityGlobalIds: string[] }>; ResultGroups: Array<{ GlobalId: string; ExpressId: number; Name?: string; Description?: string; ObjectType?: string; TheoryType?: string; IsLinear?: boolean; ResultForLoadGroupGlobalId?: string; ActivityGlobalIds: string[] }> };
    /** All IfcStructuralAnalysisModel containers. */
    analysisModels(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; LoadGroupGlobalIds: string[]; ResultGroupGlobalIds: string[]; ItemGlobalIds: string[] }>;
    /** All IfcStructuralMember subtype occurrences (curve, surface). */
    members(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; Thickness?: number; ConnectionGlobalIds: string[]; ActivityGlobalIds: string[]; AnalysisModelGlobalIds: string[] }>;
    /** All IfcStructuralConnection subtype occurrences, with resolved support conditions. */
    connections(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; MemberGlobalIds: string[]; ActivityGlobalIds: string[]; AnalysisModelGlobalIds: string[]; AppliedCondition?: { ExpressId: number; Type: string; Name?: string; Components: Record<string, number | boolean> } }>;
    /** All IfcStructuralActivity subtype occurrences — applied actions and computed reactions. */
    activities(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Type: string; Kind: 'Action' | 'Reaction' | 'Unknown'; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; GlobalOrLocal?: string; DestabilizingLoad?: boolean; AppliesToGlobalId?: string; GroupGlobalIds: string[]; AppliedLoad?: BimStructuralLoad }>;
    /** All IfcStructuralLoadGroup / IfcStructuralLoadCase entities. */
    loadGroups(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Type: string; Name?: string; Description?: string; ObjectType?: string; PredefinedType?: string; ActionType?: string; ActionSource?: string; Coefficient?: number; Purpose?: string; SelfWeightCoefficients?: number[]; ActivityGlobalIds: string[] }>;
    /** All IfcStructuralResultGroup entities. */
    resultGroups(modelId?: string): Array<{ GlobalId: string; ExpressId: number; Name?: string; Description?: string; ObjectType?: string; TheoryType?: string; IsLinear?: boolean; ResultForLoadGroupGlobalId?: string; ActivityGlobalIds: string[] }>;
  };
  /** IFC 5D cost graph and decimal evaluation from the loaded source snapshot */
  cost: {
    /** Read the complete canonical cost graph. */
    data(modelId?: string): BimCost.CostGraphData;
    /** List IfcCostSchedule records. */
    schedules(modelId?: string): BimCost.CostScheduleData[];
    /** List IfcCostItem records. */
    items(modelId?: string): BimCost.CostItemData[];
    /** List IfcCostValue and IfcAppliedValue records. */
    values(modelId?: string): BimCost.CostValueData[];
    /** Evaluate an IfcCostItem using decimal arithmetic. */
    evaluateItem(ref: BimCost.EntityRef, options?: BimCost.CostEvaluationOptions): BimCost.CostEvaluationData;
    /** Evaluate an IfcCostValue using decimal arithmetic. */
    evaluateValue(ref: BimCost.EntityRef, options?: BimCost.CostEvaluationOptions): BimCost.CostEvaluationData;
  };
  /** Geometric clash / interference detection over host-meshed ClashElement[]. Read-only analysis - selectors are IFC-type globs (e.g. "IfcDuct*|IfcPipe*", "!IfcSpace"), never GlobalIds. The host meshes the model and builds the elements. */
  clash: {
    /** Run a custom set of clash rules over the elements. Each rule is { id, name, a, b?, mode: "hard"|"clearance", tolerance?, clearance?, severity? } where a/b are IFC-type selectors (omit b for a self-clash within a). */
    run(elements: Array<{ key: string; ref: number; model: string; tag: string; name?: string; storey?: string; bounds: { min: [number, number, number]; max: [number, number, number] }; positions: number[]; indices: number[] }>, rules: Array<{ id: string; name: string; a: string; b?: string; mode: "hard" | "clearance"; tolerance?: number; clearance?: number; severity?: "critical" | "major" | "minor" | "info" }>, options?: { tolerance?: number; excludeVoidsAndHosts?: boolean; maxCandidatePairs?: number }): Promise<BimClash.ClashResult>;
    /** Run the standard discipline clash matrix (MEP x STR, HVAC x ARCH, ...). options.mode picks the preset detection mode; remaining options are forwarded as run settings. */
    matrix(elements: Array<{ key: string; ref: number; model: string; tag: string; name?: string; storey?: string; bounds: { min: [number, number, number]; max: [number, number, number] }; positions: number[]; indices: number[] }>, options?: { mode?: "hard" | "clearance"; tolerance?: number; excludeVoidsAndHosts?: boolean; maxCandidatePairs?: number }): Promise<BimClash.ClashResult>;
    /** Group a clash result into clusters (the unit of a single BCF topic). By default, grouping uses "cluster". */
    group(result: Pick<BimClash.ClashResult, "clashes"> & Partial<BimClash.ClashResult>, by?: "cluster" | "rule" | "typePair" | "element" | "storey"): BimClash.ClashGroup[];
    /** Get the built-in discipline-pair rule presets. */
    presets(): BimClash.ClashRulePreset[];
    /** Get the standard discipline matrix as runnable clash rules. mode picks the detection mode ("hard" | "clearance"). */
    disciplineRules(mode?: "hard" | "clearance"): BimClash.ClashRule[];
  };
  /** Validate IDS XML against the active model */
  ids: {
    /** Check IDS XML against the active model, including pending edits. Returns counts and failing entity details. */
    validate(idsXml: string): Promise<Omit<BimIds.IDSValidationReport, 'timestamp'> & { timestamp: string }>;
  };
  /** Data export */
  export: {
    /** Export entities to CSV string */
    csv(entities: BimEntity[], options: { columns: string[]; filename?: string; separator?: string; targetUnits?: { length: { symbol: string; siScale: number }; area: { symbol: string; siScale: number }; volume: { symbol: string; siScale: number } }; quantityColumns?: { nameIncludes?: string[]; maxColumns?: number; includeOpeningDimensions?: boolean } }): string;
    /** Export entities to JSON array */
    json(entities: BimEntity[], columns: string[]): Record<string, unknown>[];
    /** Export entities to IFC STEP text. Omit `entities` for the whole model; an empty list is a filter that matched nothing and is refused. Pass filename to auto-download a valid .ifc file */
    ifc(entities?: BimEntity[], options?: BimExport.ExportStepOptions): string | Uint8Array;
    /** Trigger a browser file download with the given content. mimeType defaults to text/plain. */
    download(content: string, filename: string, mimeType?: string): void;
  };
  /** Present computed results as A2UI surfaces and return a host-generated surface ID. Limits per run are 8 surfaces, 2000 rows per table and 256 KiB of serialized surfaces. Example: const walls = bim.query.byType("IfcWall"); bim.ui.table({ columns: [{ path: "Name" }], rows: walls }); */
  ui: {
    /** Show a table with columns [{path, label?}] and either computed rows or an IFC query. Pass query results directly as rows, or map them to objects keyed by column path with an optional ref. */
    table(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'table' }>, 'kind'>): string;
    /** Show KPI tiles from items [{label, value?, query?, aggregate?, path?, unit?, tone?}]. Supply a computed value or a query for each item. */
    stats(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'stats' }>, 'kind'>): string;
    /** Show a bar or pie chart grouped by groupBy, with a query or computed data [{label, value, refs?}]. */
    chart(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'chart' }>, 'kind'>): string;
    /** Show a colour legend grouped by the field path by, with an optional IFC query. */
    legend(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'legend' }>, 'kind'>): string;
    /** Show viewer actions for refs or a query. Supply actions such as select, isolate, flyTo or exportCsv, and optional followUps [{label, prompt}]. */
    actions(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'actions' }>, 'kind'>): string;
    /** Show a highlighted note with text and optional title and tone. */
    callout(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'callout' }>, 'kind'>): string;
    /** Show an IFC entity card for an EntityRef object or a "modelId:expressId" string. */
    entity(ref: BimUi.ScriptUiRef): string;
    /** Show a compact entity list from refs or an IFC query, with an optional title and label field path. */
    list(spec: Omit<Extract<BimUi.ScriptUiSection, { kind: 'list' }>, 'kind'>): string;
    /** Show several sections in one surface. Pass { title?, card?, sections: [{ kind, ...fields }] }. Supported kinds are text, table, stats, chart, legend, actions, callout, entity and list. */
    show(spec: BimUi.ScriptUiSurface): string;
  };
  /** Outbound HTTP requests, restricted to https: hosts covered by a granted network.fetch:<host> capability. */
  network: {
    /** Fetch an https: URL. `options.method` is GET (default) or POST; `options.headers`/`body` are optional. Throws if the host is not granted or the response exceeds the byte cap. */
    fetch(url: string, options?: { method?: "GET" | "POST"; headers?: Record<string, string>; body?: string; timeoutMs?: number; maxBytes?: number }): Promise<{ status: number; headers: Record<string, string>; body: string; truncated: boolean }>;
  };
  /** Host-side bounded SPARQL and SHACL rule evaluation over extension-supplied RDF datasets. Requires the semantic.evaluate capability. */
  semantic: {
    /** Load RDF inputs (Turtle or N-Triples) into a disposable metered private graph, run ordered SPARQL CONSTRUCT operations, validate compiled bounded SHACL shapes, and execute read-only SELECT queries. */
    evaluate(request: BimSemantic.SemanticRuleRequest): Promise<BimSemantic.SemanticRuleResult>;
  };
};
