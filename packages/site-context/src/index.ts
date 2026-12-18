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
export { AMSTERDAM_AHN_TILE, readAhnTerrain, type AhnTerrainOptions, type AhnTile, type DutchContextBounds } from './providers/ahn.js';
export { readBgtContext, type BgtContextFeature, type BgtContextOptions, type BgtContextResult } from './providers/bgt.js';
export { readDutchTerrain, type DutchTerrainOptions, type DutchTerrainGrid, type DutchTerrainResult } from './providers/dutch-terrain.js';
export { DUTCH_CONTEXT_DATASETS, DUTCH_BGT_SURFACE_DATASETS } from './providers/dutch-catalog.js';
export { OSM_STREETSCAPE_DATASETS, readOsmStreetscape, type StreetscapeOptions, type StreetscapeResult,
  type StreetscapeFeature, type StreetscapeGeometry, type StreetscapeKind, type StreetscapeMeshRole, type StreetscapeGrade } from './providers/osm-streetscape.js';
export { ELEVATION_CATALOG, readElevationWindow } from './providers/elevation.js';
export { planElevationWindowCoverage } from './providers/elevation-coverage.js';
export { freezeContextSnapshot, verifyFrozenContextSnapshot } from './frozen.js';

export { contextSnapshotFromFootprintIntermediate, type FootprintMassingOptions } from './footprint-preview.js';

export { readElevationMosaic, splitDatelineBounds } from './providers/elevation-mosaic.js';
export type { ElevationMosaicGap, ElevationMosaicResult } from './providers/elevation-mosaic.js';
export type { ElevationCogSource, ElevationWindowGrid, ElevationWindowOptions, ElevationGapCode } from './providers/elevation-types.js';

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

export { fetchThreeDBagArea, validateThreeDBagAreaBounds, type ThreeDBagAreaOptions, type ThreeDBagAreaResult } from './providers/three-d-bag-area.js';
export { BERLIN_LOD2_DATASET, BERLIN_DGM1_DATASET } from './providers/berlin/catalog.js';
export { fetchBerlinLod2, berlinLod2Snapshot, type BerlinLod2Result } from './providers/berlin/lod2.js';
export { fetchBerlinDgm1, type BerlinDgm1Result } from './providers/berlin/dgm.js';
export type { BerlinAreaOptions } from './providers/berlin/request.js';

export { HELSINKI_CONTEXT_CATALOG } from './providers/helsinki/catalog.js';
export { loadHelsinkiTerrain, type HelsinkiBounds, type HelsinkiTerrainResult } from './providers/helsinki/terrain.js';
export { loadHelsinkiBuildings, type HelsinkiBuilding, type HelsinkiBuildingsResult } from './providers/helsinki/buildings.js';

export { VIENNA_BUILDINGS_DATASET, VIENNA_TERRAIN_DATASET, viennaHeightToAdria } from './providers/vienna/catalog.js';
export { fetchViennaBuildings, type ViennaBuildingsOptions } from './providers/vienna/buildings.js';
export { fetchViennaTerrain, type ViennaTerrainOptions } from './providers/vienna/terrain.js';
export type { ViennaAreaOptions, ViennaTransport } from './providers/vienna/tiles.js';
export { readDutchBagFootprints } from './providers/dutch-bag-footprints.js';
export { loadHelsinkiVectors, type HelsinkiVectorLayer, type HelsinkiVectorFeature, type HelsinkiVectorResult } from './providers/helsinki/street-vectors.js';
export { loadHelsinkiBuildingMassing, type HelsinkiMassingOptions } from './providers/helsinki/massing.js';
export { createViennaSameOriginFetch, VIENNA_ZIP_RELAY_PATH } from './providers/vienna/zip-transport.js';
export { VIENNA_TREES_DATASET, readViennaTrees, type ViennaTreeOptions, type ViennaTreePoint } from './providers/vienna/trees.js';
export {
  readBerlinStreetscape, type BerlinStreetscapeOptions, type BerlinStreetscapeResult,
  type BerlinStreetscapeFeature, type BerlinStreetscapeGeometry, type BerlinStreetscapeKind,
} from './providers/berlin/streetscape.js';

export { fetchFranceStreetscape } from './providers/france-streetscape.js';
export { englandCogTerrainDataset } from './providers/england-cog.js';
export { englandBuildingsDataset, loadEnglandBuildings } from './providers/england-buildings.js';
export { loadEnglandContext } from './providers/england-context.js';
