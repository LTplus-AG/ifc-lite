# Context corpus evidence ledger

`context-corpus.json` is the bounded first W00 slice for discussion #13091.
It inventories evidence; it does not admit new model bytes, certify a vendor,
or claim a production city import or a viewer run. Louis True is the accountable
submitter for maintaining these rows, not the author or certifier of each source.

The existing `tests/models/manifest.json` supplies the four CC0
`bonsai-topo-control-v1` assets: IFC, LandXML, XYZ and an independent five-point
control declaration. Their digests, immutable source revision and rights are
cross-checked by the corpus test. Coordinate values remain in the pinned external
`control.json`; the ledger's 0.001 m tolerance is read from that declaration,
not reconstructed here.
Use `pnpm fixtures` for absent assets; the existing #5051 Rust and browser tests
perform numerical comparisons and retain their fixture/runtime skip behavior.
This slice did not execute those witnesses. Synthetic control readiness does
not close R1's real CityJSON/IFC placement requirement.

Research rows record the spike's input hashes and observations from
`scripts/spikes/city-context/README.md` and scratch inputs inspected on
2026-12-09. The provider hashes identify all five observed responses. No input
or bulk receipt is copied into git. Public availability is not redistribution
permission: rights remain unreviewed and independent coordinate/height controls
are missing. A compound CRS identifier is retained without guessing a vertical
operation; missing CRS remains unknown. Observed polygon counts describe the
Python extraction only. Runtime/hardware and production outputs are explicitly
unrecorded, not inferred.

The five quality labels qualify individual capabilities, independently of rights
admission and execution status. `rendered` on the synthetic row refers to its
existing production test witness; it does not mean this ledger ran that test.
All ten regional/scenario acceptance rows stay open, with concrete missing
evidence. In particular current 3DBAG, PLATEAU, measured German state data and
permissioned road/rail contributor controls are outstanding. No contributor was
contacted or artifact uploaded for this slice. The four existing CC0 assets were
fetched through `pnpm fixtures` and their bytes checked against the pinned hashes;
this is evidence-inventory verification, not a new geometry or viewer run.

The Vitest test checks data admission, manifest consistency, research quarantine
and acceptance-gap coverage. Root `pnpm test` and `pnpm typecheck` provide the
existing runner wiring; there is no new gate or production export.

`helsinki-suomenlinna.tif` is a 5 × 5 pixel, 1 m crop of the City of Helsinki
2021 elevation model. CC BY 4.0. The only modification is cropping by request.
Repeat it with WCS 1.0.0 `GetCoverage` on the [official API](https://kartta.hel.fi/ws/geoserver/avoindata/wcs),
coverage `avoindata:Korkeusmalli_2021_1m`, CRS `EPSG:3879`, bounds
`25499164,6670225,25499169,6670230`, width and height `5`, format `GeoTIFF`.

`helsinki-suomenlinna-footprints.json.gz` records City of Helsinki WFS
building-register footprints. CC BY 4.0. The AOI is E/N
`25499117,6670178,25499217,6670278`. gzip preserves the original response bytes.

`england-dtm-tile.tif` is made up. It has the layout of one 5 km tile of the
Environment Agency terrain model (`TQ38sw`: 5,000 × 5,000 Float32 samples at 1 m,
British National Grid, blocks of 256 × 256 packed with DEFLATE) and holds no survey
data. All 400 blocks point at the same 256 × 256 samples, so the file stays small.
The height is `(row mod 256) × 0.5 + (column mod 256) × 0.25`, and the sample at row
20, column 110 of each block is missing. The block offsets start at byte 512, the
block lengths at byte 2112 and the block at byte 3712.

`ahn-delft.tif` records PDOK's answer for the Dutch terrain model AHN4 in Delft. CC0 1.0. It has 131 × 131
Float32 samples at 1 m, averaged by the service from 0.5 m, over E/N `84509.5,447509.5,84640.5,447640.5`: the
area `84560,447560,84590,447590` with the 50 m margin that `loadDutchTerrain` reads around it. A third of the
area has no ground, under buildings and on water. Repeat it with the address the test expects.

`bev-dtm-file.tif.gz` is made up. Unpacked, it has the layout of one 50 km file of the BEV's Austrian terrain model
(`ALS_DTM_CRS3035RES50000mN2800000E4750000.tif`): BigTIFF, 50,001 × 50,001 Float32 samples at 1 m in EPSG:3035, the
overviews of 25,000 and 12,500 samples, and blocks of 512 × 512. It holds no survey data. GDAL 3 packed its one block with
LZW and the floating point predictor; every entry of every level points at it. The height is `150 + row / 4 + column / 8`
within the block, and the sample at row 20, column 110 is missing. The block is the last 15,880 of 168,548 bytes.

`bev-height-grid.zip` is made up too, by `heightArchive` in `test/bev-files.ts`: the archive and raster layout of the BEV's
Höhen-Grid with -0.463 m in every sample, the value of the worked example that EPSG gives for EPSG:9275.

`montreal-outremont-lod2.zip` and `montreal-outremont-mnt.zip` are compact offline
crops adapted from Ville de Montréal via Données Québec under
[CC BY 4.0](https://www.donneesquebec.ca/licence/#cc-by) —
[Bâtiments 3D 2020](https://www.donneesquebec.ca/recherche/dataset/vmtl-batiments-3d-2020-maquette-lod2-avec-textures)
(`O03_2020.gml` in nested `O03_2020_GML.zip`, buildings `1352993` with pitched LoD2 roofs
and `1352802`, with texture coordinate blocks omitted) and
[Modèle numérique de terrain (MNT) 2015](https://www.donneesquebec.ca/recherche/dataset/vmtl-modele-numerique-de-terrain-mnt)
(`TIN 2015 - Outremont.gml`, 287 bare-earth triangles intersecting `295615,5041515,295645,5041545`).
Coordinates are NAD83(CSRS) / MTM zone 8 (`EPSG:2950`) with CGVD28 heights (`EPSG:5713`).
