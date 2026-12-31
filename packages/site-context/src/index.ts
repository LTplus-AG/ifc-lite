/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/site-context — the site around a georeferenced building as data:
 * swissALTI3D terrain and the cadastral parcel in one local frame stated in
 * EPSG:2056 / EPSG:5728, written as a self-describing GLB. Headless: the
 * viewer, the CLI and the MCP server share this core.
 */

export { buildSiteContext } from './build.js';
export { BUILDING_SET } from './buildings-layer.js';
export { SUBJECT_MIN_OVERLAP } from './buildings-footprint.js';
export { SiteContextCoverageError } from './frame.js';
export { encodeSiteContextGlb } from './glb-encode.js';
export { contextSnapshotFromSiteContext, decodeContextSnapshotGlb, encodeContextSnapshotGlb } from './snapshot-glb.js';
export type { ContextSnapshot } from './snapshot-types.js';
export { isAllowedSwisstopoUrl, SiteContextHostRefused, swisstopoOnlyFetch, SWISSTOPO_HOSTS } from './host-allowlist.js';
export { decodeSiteContextGlb, SiteContextFormatError } from './glb-decode.js';
export {
  summarizeSiteContext,
  type SiteContextBuildingsSummary,
  type SiteContextLayerSummary,
  type SiteContextParcelSummary,
  type SiteContextSummary,
} from './summary.js';
export type {
  BuildingsOptions,
  BuildingsReader,
  BuildSiteContextOptions,
  JsonValue,
  MapPoint,
  SiteContextDocument,
  SiteContextFeature,
  SiteContextGeodata,
  SiteContextIssue,
  SiteContextIssueSeverity,
  SiteContextLayer,
  SiteContextLayerKind,
  SiteContextMesh,
  SiteContextMeshPart,
  SiteContextOriginHeight,
  SiteContextProgress,
} from './types.js';

export { planContext } from './planning/plan.js';
export { SWISS_CONTEXT_CATALOG } from './providers/swiss-catalog.js';
export { buildSwissContextFromPlan } from './providers/swiss.js';
export type { ContextPlan, ContextPlanRequest } from './planning/plan.js';

export { contextSnapshotFromCityModel, type CityModelData, type CityModelSource } from './city-model.js';
export { planSwissContextAtSite } from './providers/swiss-plan.js';

export { fetchFranceContext, type FranceContextOptions } from './providers/france.js';
export { matchContextSubject } from './buildings-footprint.js';
export { prepareBasemapContext } from './providers/basemap.js';
export { fetchThreeDBagBuilding, THREE_D_BAG_AREA_ADAPTER_ID } from './providers/three-d-bag.js';
export { readBgtContext } from './providers/bgt.js';
export { OSM_STREETSCAPE_CREDITS, readOsmStreetscape, readStreetMapTile, STREETSCAPE_ZOOM, type StreetMapShape } from './providers/osm-streetscape.js';
export { ELEVATION_CATALOG, readElevationWindow } from './providers/elevation.js';
export { planElevationWindowCoverage } from './providers/elevation-coverage.js';
export { freezeContextSnapshot, verifyFrozenContextSnapshot } from './frozen.js';

export { contextSnapshotFromFootprintIntermediate, type FootprintMassingOptions } from './footprint-preview.js';
export type { MeasuredSurface } from './measured-heights.js';

export { readElevationMosaic, splitDatelineBounds } from './providers/elevation-mosaic.js';
export type { ElevationMosaicGap, ElevationMosaicResult } from './providers/elevation-mosaic.js';
export type { ElevationCogSource, ElevationTransport, ElevationWindowGrid, ElevationWindowOptions, ElevationGapCode } from './providers/elevation-types.js';
export { JAPAN_GSI_TERRAIN } from './providers/japan-gsi.js';
export { createElevationGridSampler } from './providers/elevation-planetary.js';
export {
  DEFAULT_MAPTERHORN_BUDGET,
  MAPTERHORN_CREDIT,
  prepareTerrainTileSnapshot,
  readTerrainGround,
  readTerrainHeight,
  readTerrainTile,
  TERRAIN_GLOBAL_ZOOM,
  TERRAIN_MAX_ZOOM,
  type DecodeTile,
  type MapterhornBudget,
  type TerrainHeight,
  type TerrainTile,
  type TerrainTileOptions,
} from './providers/mapterhorn.js';
export {
  DEFAULT_OVERTURE_BUDGET,
  readOvertureFootprints,
  type OvertureBudget,
  type OvertureFootprintOptions,
  type OvertureFootprints,
} from './providers/overture.js';

export { prepareElevationSnapshot, type ElevationSnapshotOptions } from './elevation-snapshot.js';
export type { FrozenContextManifest } from './frozen-types.js';
export { PLATEAU_ADAPTER_ID, PLATEAU_CONTEXT_CATALOG, preparePlateauCityGmlContext, type PlateauCityGmlOptions } from './providers/plateau.js';
export {
  FOOTPRINT_PREVIEW_ADAPTER_ID,
  GLOBAL_ELEVATION_ADAPTER_ID,
  WORLDWIDE_CONTEXT_CATALOG,
} from './providers/worldwide-catalog.js';
export {
  planCorridorPolyline,
  summarizeCorridorCoverage,
  type CorridorChainageSummary,
  type CorridorFrameInput,
  type CorridorPartitionInput,
  type CorridorPlanResult,
  type CorridorPointResult,
  type CorridorRequestInput,
  type CorridorWindowResult,
} from './corridor.js';
export {
  computeSiteEarthworks,
  type TerrainMeshInput,
  type GradingPadInput,
  type EarthworksRequest,
  type PadEarthworksSummary,
  type GradedTerrainMesh,
  type EarthworksResult,
} from './earthworks.js';
export {
  buildSunVectorStepsForDay,
  analyzeSiteSolarShadows,
  type ShadowCasterRole,
  type ShadowMeshInput,
  type SolarSamplePoint,
  type SunVectorStep,
  type SolarShadowRequest,
  type SampleShadowResult,
  type OwnerShadowSummary,
  type SolarShadowResult,
} from './solar-analysis.js';
export {
  certifySiteControlPoints,
  evaluateSiteGeoidGrid,
  type ControlPointInput,
  type ControlCertificationRequest,
  type ControlPointResidual,
  type GeodeticPlacementReceipt,
  type GeoidGridEvaluationResult,
} from './geodetic-cert.js';

export { fetchThreeDBagArea, THREE_D_BAG_AREA_INCOMPLETE, validateThreeDBagAreaBounds, type ThreeDBagAreaOptions, type ThreeDBagAreaResult } from './providers/three-d-bag-area.js';
export { fetchBerlinLod2, berlinLod2Snapshot, type BerlinLod2Result } from './providers/berlin/lod2.js';
export { fetchBerlinDgm1, type BerlinDgm1Result } from './providers/berlin/dgm.js';
export type { BerlinAreaOptions } from './providers/berlin/request.js';
export { fetchMontrealLod2, montrealLod2Snapshot, type MontrealLod2Result } from './providers/montreal/lod2.js';
export { fetchMontrealMnt, type MontrealMntResult } from './providers/montreal/mnt.js';
export { MONTREAL_LOD2_DATASET, MONTREAL_MNT_DATASET } from './providers/montreal/catalog.js';
export type { MontrealAreaOptions } from './providers/montreal/request.js';
export { fetchPragueLod2, pragueLod2Snapshot, type PragueLod2Result } from './providers/prague/lod2.js';
export { fetchPragueDtm, type PragueDtmResult } from './providers/prague/dtm.js';
export { PRAGUE_LOD2_DATASET, PRAGUE_DTM_DATASET } from './providers/prague/catalog.js';
export type { PragueAreaOptions } from './providers/prague/request.js';

export { HELSINKI_CONTEXT_CATALOG } from './providers/helsinki/catalog.js';
export { loadHelsinkiTerrain, type HelsinkiBounds, type HelsinkiTerrainResult } from './providers/helsinki/terrain.js';

export { readDutchBagFootprints } from './providers/dutch-bag-footprints.js';
export { loadHelsinkiVectors } from './providers/helsinki/street-vectors.js';
export { readViennaTrees } from './providers/vienna/trees.js';
export { readBerlinStreetscape } from './providers/berlin/streetscape.js';

export { fetchFranceStreetscape } from './providers/france-streetscape.js';
export { streetscapeCredits, type StreetscapeCreditProvider } from './providers/streetscape-credits.js';
export { nearCountry } from './providers/country-outline.js';
export { loadEnglandContext } from './providers/england-context.js';
export { loadDutchTerrain } from './providers/dutch-ahn.js';
export { loadAustriaTerrain } from './providers/austria-bev.js';
export { ENGLAND_TERRAIN_DATASET_ID, loadEnglandSurface } from './providers/england-surface.js';
export { fetchViennaBlocks, type ViennaBlocksOptions } from './providers/vienna/blocks.js';
export { VIENNA_BLOCKS_DATASET } from './providers/vienna/catalog.js';
export type { ViennaHeights } from './providers/vienna/heights.js';
