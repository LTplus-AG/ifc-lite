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

`helsinki-suomenlinna-tiles.json.gz` records the official City of Helsinki
untextured LoD2 tile responses used by the 2 m Suomenlinna B 10 test query,
including the original root, external tileset directory chain and leaf GLB.
The JSON maps paths relative to the [official root](https://kartta.hel.fi/3d/datasource-data/16fc3fd5-df6d-4f48-bfd5-9aeee430a02f/tileset.json)
to base64-encoded bytes as received on 16 December 2026. City of Helsinki,
CC BY 4.0. The recording narrows the request area and does not modify the
downloaded responses.

`helsinki-suomenlinna-footprints.json.gz` and
`helsinki-suomenlinna-massing.tif.gz` record City of Helsinki WFS
building-register footprints and a matching WCS N2000 elevation grid.
CC BY 4.0. The footprint AOI is E/N
`25499117,6670178,25499217,6670278`. The 102 × 102 grid includes one
additional pixel on each side of the footprint request. gzip preserves
the original response bytes.
