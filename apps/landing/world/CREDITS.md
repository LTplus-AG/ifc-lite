# Credits

Third-party sources behind the world's files. Add a row when you add a source.

| Used in | Source | Licence |
|---|---|---|
| space, node, the room mirrored in bolt | Poly Haven models: modern_arm_chair_01, metal_stool_02, desk_lamp_arm_01, stationery_supplies, potted_plant_02, measuring_tape_01, planter_pot_clay | CC0 1.0 |
| space, node, the room mirrored in bolt | Poly Haven textures: laminate_floor_02, hinoki_planks, oak_veneer_04, poly_wool_herringbone, concrete_wall_008 | CC0 1.0 |
| point, bits | Fragment Mono (packages/brand/fonts), cast as a distance field | SIL Open Font Licence 1.1 |
| the page's text, the preview image | Archivo and Fragment Mono (packages/brand/fonts) | SIL Open Font Licence 1.1 |
| building, storey | Poly Haven textures: concrete_wall_008, oak_wood_planks, gravel_floor_02, leafy_grass, forrest_ground_01 | CC0 1.0 |
| building, storey | Poly Haven models: modern_ceiling_lamp_01, modern_coffee_table_01, mid_century_lounge_chair, modern_arm_chair_01, potted_plant_02, outdoor_table_chair_set_01 | CC0 1.0 |
| site, city, the night picture in bits, context of building, storey, space | swissALTI3D (0.5 m relief), swissSURFACE3D Raster (0.5 m surface), SWISSIMAGE 10 cm and its mosaic from the map service (aerial photographs, inside Switzerland only; the land beyond has an invented colour), swissBOUNDARIES3D (the border), swissBUILDINGS3D 3.0 (houses), swissTLMRegio (lakes, settlements behind the far lamps): **© swisstopo** | Swiss open government data, free use with source reference |
| site, city, the night picture in bits | Base vector tiles, ch.swisstopo.base.vt (roads and settlements behind the near lamps): **© swisstopo, © FDFA, © FOEN, © FOCP, © SAC, © Naturefriends Switzerland, © opentransportdata.swiss, © pharmaSuisse** | Swiss open government data, free use with source reference |
| site, city, the night picture in bits, context of building, storey, space | swissALTIRegio, edition 2026 (wide relief). Reference to be given with every publication, word for word: **Bundesamt für Landestopografie swisstopo; Tarquini S., I. Isola, M. Favalli, A. Battistini, G. Dotta (2023). TINITALY, a digital elevation model of Italy with a 10 meters cell size (Version 1.1). Istituto Nazionale di Geofisica e Vulcanologia (INGV). https://doi.org/10.13127/tinitaly/1.1; DGM Österreich, geoland.at; DGM1, Bayerische Vermessungsverwaltung – www.geodaten.bayern.de; DGM1, Baden-Württemberg: LGL, www.lgl-bw.de, dl-de/by-2-0; RGEAlti, Institut National de l’information géographique et forestière, données originales tétéchargées sur https://geoservices.ign.fr/rgealti#telechargement5m, mise à jour du juillet 2023** | Swiss open government data, free use with source reference |

The pages that show stops `site` and `city` must carry "© swisstopo" and lead to this list; the source reference is a condition of use.
Colours were changed: shadows of the flight lifted, the parcel repainted, snow and forest added. The new building and its plot are invented.

## Made for this page

Everything else in `public/world` is made by the scripts in this folder and has no outside source:

- `model`: the building, an IFC4X3 file written by `ifc/build.ts` with `@ifc-lite/create`. `bolt`, `mesh`, `building`, `storey`, `space`
  and `node` show parts of it.
- The trees, leaves and garden plants in `building`, `storey` and `city`: grown by `blender/tree_grow.py`, `trees.py` and `shared_trees.py`. The
  leaf pictures are renders of these models, not photographs. The paddle steamer and the sun maps in `life`, the clouds and noise.
- All other materials, and the light on all surfaces.

Libraries that ship with the page: three.js (MIT), postprocessing (Zlib), n8ao (CC0 1.0).
