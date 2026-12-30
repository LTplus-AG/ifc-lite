/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Examples and reference footer sections of the CLI's `--help` text.
 * Split out of `help.ts` so adding commands to `help.ts` stays well below
 * the module-size limit while keeping the rendered `--help` output identical.
 */

export const HELP_EXAMPLES = `
  Examples:
    ifc-lite info model.ifc
    ifc-lite query model.ifc --type IfcWall --json
    ifc-lite query model.ifc --type IfcDoor --props --limit 5
    ifc-lite query model.ifc --type IfcWall --materials --classifications --json
    ifc-lite query model.ifc --type IfcWall --all --json
    ifc-lite query model.ifc --type IfcWall --quantity-names
    ifc-lite query model.ifc --type IfcWall --sum GrossSideArea
    ifc-lite query model.ifc --type IfcWall --group-by material --json
    ifc-lite query model.ifc --spatial --summary
    ifc-lite query model.ifc --spatial
    ifc-lite props model.ifc --id 42
    ifc-lite export model.ifc --format csv --type IfcWall --columns Name,Type,GlobalId
    ifc-lite export model.ifc --format json --type IfcWall,IfcDoor
    ifc-lite export model.ifc --format glb --name-by-global-id --out model.glb
    ifc-lite export model.ifc --format cityjson --out model.city.json
    ifc-lite export model.ifc --format geoparquet --out footprints.parquet
    ifc-lite schedule model.ifc --type IfcDoor --columns "Name=Name, Mark=Pset_DoorCommon.Reference"
    ifc-lite schedule model.ifc --type IfcWall --columns "Name,Qto_WallBaseQuantities.NetVolume" --where Pset_WallCommon.IsExternal=true --format json
    ifc-lite schedule model.ifc --type IfcDoor --columns "Name=Name, Fire=Pset_DoorCommon.FireRating, Area=Qto_DoorBaseQuantities.Area" --group-by Fire --sort "Area:desc" --subtotals "count, sum:Area"
    ifc-lite schedule model.ifc --preset door
    ifc-lite schedule model.ifc --preset material-takeoff --format json
    ifc-lite schedule model.ifc --preset door --format md
    ifc-lite schedule model.ifc --preset door --format html > doors.html
    ifc-lite schedule model.ifc --preset door --save door-schedule.json
    ifc-lite schedule model.ifc --spec door-schedule.json --format json
    ifc-lite schedule tasks model.ifc
    ifc-lite schedule tasks model.ifc --json
    ifc-lite schedule tasks model.ifc --format csv
    ifc-lite diagnose-geometry model.ifc --json
    ifc-lite diagnose-geometry model.ifc --type IfcWall
    ifc-lite diagnose-geometry model.ifc --product 0YvCT2_$X3_xJG3rzD8L_8
    ifc-lite ids model.ifc requirements.ids --json
    ifc-lite bcf create --title "Missing door" --out topic.bcf
    ifc-lite clash model.ifc --matrix --json
    ifc-lite clash model.ifc --a "IfcDuct*|IfcPipe*" --b "IfcWall*" --mode clearance --clearance 0.05
    ifc-lite clash model.ifc --matrix --bcf clashes.bcfzip
    ifc-lite create wall --height 3 --thickness 0.2 --start 0,0,0 --end 5,0,0 --out wall.ifc
    ifc-lite create stair --number-of-risers 12 --riser-height 0.175 --width 1.2 --out stair.ifc
    ifc-lite create door --width 0.9 --height 2.1 --position 0,0,0 --out door.ifc
    ifc-lite create i-shape-beam --start 0,0,3 --end 5,0,3 --out beam.ifc
    ifc-lite create wall --from-json --out w.ifc < params.json
    ifc-lite create wall --pset '{"Name":"Pset_WallCommon","Properties":[{"Name":"IsExternal","NominalValue":true}]}' --out w.ifc
    ifc-lite create wall --material '{"Name":"Concrete","Category":"Structural"}' --out w.ifc
    ifc-lite create wall --color 0.8,0.2,0.2 --out w.ifc
    ifc-lite eval model.ifc "bim.query().byType('IfcWall').count()"
    ifc-lite eval model.ifc "bim.storeys().map(s => s.name)"
    ifc-lite run analysis.js model.ifc
    ifc-lite schema
    ifc-lite schema --compact
    ifc-lite merge arch.ifc struct.ifc mep.ifc --out federated.ifc
    ifc-lite convert model.ifc --schema IFC4 --out model-ifc4.ifc
    ifc-lite convert investigation.ags --out boreholes.ifc --json
    ifc-lite diff model-v1.ifc model-v2.ifc --json
    ifc-lite diff model-v1.ifc model-v2.ifc --by-entity
    ifc-lite diff model-v1.ifc model-v2.ifc --by-content --identity-out renames.json
    ifc-lite diff model-v1.ifc model-v2.ifc --identity-in renames.json
    ifc-lite diff model-v1.ifc model-v2.ifc --geometry --split-merge --successors --json
    ifc-lite diff model-v1.ifc model-v2.ifc --key-from Pset_Asset.AssetId --lineage-out lineage.json
    ifc-lite git-setup
    ifc-lite git-setup --write
    ifc-lite git-diff model-v1.ifc model-v2.ifc
    ifc-lite git-diff model-v1.ifc model-v2.ifc --json
    ifc-lite git-merge base.ifc ours.ifc theirs.ifc --out merged.ifc
    ifc-lite rekey costs.csv --lineage lineage.json --key-column GlobalId --out costs-v2.csv
    ifc-lite validate model.ifc --json
    ifc-lite validate model.ifc --express --json
    ifc-lite validate model.ifc --verified --rattle-bin ./rattle/bin --json
    ifc-lite validate model.ifc --verified --rattle-docker ghcr.io/ltplus-ag/ifc-lite-rattle:latest --json
    ifc-lite verify-receipt model.receipt.json model.ifc
    ifc-lite verify-receipt model.receipt.json model.ifc --pubkey ifc-certify-keys.json --json
    ifc-lite lca model.ifc
    ifc-lite lca model.ifc --json
    ifc-lite lca model.ifc --csv --out lca.csv
    ifc-lite lca model.ifc --assign "Mauerwerk=02.002"
    ifc-lite bsdd class IfcWall
    ifc-lite bsdd search "concrete wall"
    ifc-lite bsdd psets IfcWall
    ifc-lite ask model.ifc "how many walls?"
    ifc-lite ask model.ifc "window-wall ratio" --json
    ifc-lite ask model.ifc "list materials" --explain
    ifc-lite view model.ifc
    ifc-lite view model.ifc --port 3456
    curl -X POST http://127.0.0.1:3456/api/command -H 'Content-Type: application/json' -d '{"action":"colorize","type":"IfcWall","color":[1,0,0,1]}'
    ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --missing "Pset_WallCommon.FireRating" --color red
    ifc-lite analyze model.ifc --viewer 3456 --type IfcSlab --where "GrossArea>100" --color orange --isolate
    ifc-lite analyze model.ifc --viewer 3456 --type IfcWall --heatmap "Qto_WallBaseQuantities.GrossSideArea"
    ifc-lite analyze model.ifc --viewer 3456 --rules rules.json --json
    ifc-lite lod model.ifc --level 0 --out model.lod0.json
    ifc-lite lod model.ifc --level 1 --out model.glb --meta model.lod1.json
    ifc-lite mcp model.ifc
    ifc-lite mcp model.ifc --read-only
    ifc-lite mcp arch.ifc struct.ifc
    ifc-lite mcp --transport http --port 8765 --token abc
    ifc-lite mcp install --client claude-desktop --dry-run
    ifc-lite georef show model.ifc --json
    ifc-lite georef check model.ifc
    ifc-lite georef fix model.ifc --out fixed.ifc
    ifc-lite georef set model.ifc --epsg 2056 --map-unit METRE --eastings 2600000 --northings 1200000 --height 400 --rotation 12.5 --out geo.ifc
    ifc-lite site-context geo.ifc --radius 300 --layers terrain,parcel,buildings --out context.glb --json
    ifc-lite oci push oci://ghcr.io/acme/tower-model:rev-c tower.ifc
    ifc-lite ref create main
    ifc-lite layer publish delta.ifcx --base main --intent "Set fire ratings" --scope "model.mutate:Pset_FireSafety*@IfcWall"
    ifc-lite layer merge blake3:abc123 --into main --preview
    ifc-lite layer log main
    ifc-lite layer bake main -o flat.ifcx
    ifc-lite gym --model model.ifc --checks schema,clash
    ifc-lite gym --model model.ifc --checks schema,clash,ids --ids rules.ids
    ifc-lite gym --seed 42 --checks schema,clash
`;

export const HELP_FOOTER = `
  Pipe-friendly:
    ifc-lite query model.ifc --type IfcWall --json | jq '.[].name'
    ifc-lite export model.ifc --format csv --type IfcSlab > slabs.csv
    echo '{"Start":[0,0,0],"End":[10,0,0],"Height":3}' | ifc-lite create wall --from-json --out w.ifc

  Create element types:
    wall, slab, column, beam, stair, roof, gable-roof, door, window,
    wall-door, wall-window, ramp, railing, plate, member, footing, pile,
    space, curtain-wall, furnishing, proxy, circular-column,
    hollow-circular-column, i-shape-beam, l-shape-member, t-shape-member,
    u-shape-member, rectangle-hollow-beam

  gym protocol (newline-delimited JSON, one command per stdin line):
    On start:            {"type":"reset","observation":{entityCounts,storeyCount,schema,bounds},"channels":{...}}
    -> {"type":"step","ops":[{"op":"setProperty"|"setAttribute"|"deleteProperty", ...}]}
    <- {"type":"reward","channels":{schema:{score,...},clash:{score,...},ids:{score,...}},"done":false}
    -> {"type":"reset"}               reloads the pristine model, replies like the initial reset
    -> {"type":"reset","seed":8}      episode factory: swaps to a generated World Gym benchmark
                                      model (optional "family"/"corrupt"/"corruptRate" fields);
                                      needs the repo checkout (tools/world-gym). Also on start via
                                      --seed <n> [--family ...] [--corrupt|--no-corrupt|--corrupt-rate p].
                                      Generated-episode resets add "episode":{seed,family,corrupted}.
    -> {"type":"close"}               exits 0
    Malformed input replies {"type":"error","message":"..."} instead of crashing.
    v0 ops: setProperty/setAttribute/deleteProperty only (mirrors bim.mutate's method
    names). Geometry-creating ops are out of scope for v0.

  Learn more: https://ifclite.com
`;
