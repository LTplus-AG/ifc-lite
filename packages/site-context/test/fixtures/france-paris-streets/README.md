# IGN Paris streetscape capture

The Lambert-93 query `[652380,6861450,652890,6861930]` intersects the Seine near Île de la Cité. Both GeoJSON payloads were fetched on 2026-12-16 at 10:22:59 UTC with WFS 2.0, sorted by CLEABS and limited to 250 records. The request selected the properties used by the adapter.

| Fixture | Layer | Source rows |
| --- | --- | ---: |
| `roads.json` | `BDTOPO_V3:troncon_de_route` | 126 |
| `water.json` | `BDTOPO_V3:surface_hydrographique` | 1 |

IGN provides BD TOPO® under the [Licence Ouverte / Open Licence 2.0](https://www.etalab.gouv.fr/licence-ouverte-open-licence/). The road geometries are source centre lines with an optional reported carriageway width. The complete Seine source polygon has three rings, including two interior rings for islands. WFS returns whole features that intersect the request, so source vectors can extend beyond the query. Source Z is retained in NGF-IGN69 where present. All streetscape inputs are for visual context.

Paris’s [municipal tree inventory](https://opendata.paris.fr/explore/dataset/les-arbres/) is a separate ODbL source. The adapter projects its recorded WGS84 tree points to Lambert-93 and preserves recorded relative heights when available. It leaves absolute base elevation and canopy dimensions unspecified. Test tree records are synthetic. Use the live smoke to capture the current inventory for local review, with the source attribution and rights alongside it.

```sh
node packages/site-context/scripts/live-smoke-france-streetscape.mjs /tmp/france-streetscape.json
```

## Live streetscape probe

On the same macOS arm64 machine, Paris returned 126 road centre lines, one Seine surface and 413 in-bounds inventoried trees in 1,039 ms (seven requests, 209,672 decoded bytes). A warm repeat took 6 ms and made zero requests. Lyon’s Guillotière window returned 262 non-fictitious road lines and two water surfaces in 226 ms (four requests, 197,592 decoded bytes). The Paris inventory returned zero tree records there, so the tree layer requests fallback while the IGN sources remain available. The Lyon warm repeat took 1 ms and made zero requests.

A Chromium 152 worker on an unrelated HTTPS origin read the IGN road, water, building and terrain responses and the Paris tree JSON in CORS mode. The worker also received an `AbortError` after cancelling a request. The raw municipal inventory is a separate ODbL source, and the normalized result preserves its attribution and leaves export unqualified. The viewer can use shared OSM data only when a primary layer is empty and the fallback source has a qualified feature of that kind.

Streetscape has a separate five-minute in-memory cache for 12 source response groups and 5 MiB. Each query admits at most four pages per IGN layer and eight Paris inventory pages, a combined 5 MiB of decoded network bodies, up to 50,000 coordinates per layer and a 15-second deadline. The first empty or failed layer can fall back independently. Partial authoritative records retain precedence.
