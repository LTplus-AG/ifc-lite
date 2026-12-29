#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Rebuilds stops 2 and 3 from public/world/model/terrace.glb, everything in public/world/building and /storey:
#   OUT=DIR world/tools/building.sh [final|draft] [trees|stage|building|storey|pack ...]
# OUT keeps the scene, the linear pictures and the raw GLBs; its grandparent folder holds city, site, space and trees with what
# their scripts made. Every bake is a Blender run of a few minutes and is skipped when its file is newer than the scene,
# so a stopped rebuild goes on where it was. RUN names the program that starts Blender with a script (default
# tools/blender.sh); BLENDER is passed on to it.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
page="$here/../../public/world"
out="${OUT:?set OUT to a folder for intermediates}"
run="${RUN:-$here/blender.sh}"
level="${1:-final}"; shift || true
steps=("$@"); [ ${#steps[@]} -gt 0 ] || steps=(trees stage building storey pack)
mkdir -p "$out/storey" "$page/building" "$page/storey"

if [ "$level" = draft ]; then
  shell=2048,32 trim=32 ground=3072,48 garden=24 mirror=48 plate=1280,96 upright=576,96 open=2048,32 court=2048,48 sun=32
else
  shell=4096,128 trim=96 ground=4096,192 garden=96 mirror=256 plate=2560,384 upright=1152,384 open=4096,192 court=3072,192 sun=128
fi

encode() { uv run -q --with numpy --with pillow --with OpenEXR python "$here/encode.py" "$@"; }

# job SCRIPT RESULT SOURCE TASK...: runs the tasks unless RESULT is newer than SOURCE.
job() {
  local script=$1 result="$out/$2" source="$out/$3"; shift 3
  if [ "$result" -nt "$source" ]; then echo "keep $result"; return; fi
  "$run" "$here/../blender/$script.py" "$out" "$@"
  [ "$result" -nt "$source" ] || { echo "no $result" >&2; return 1; }
}

trees() {
  local store="$out/../../trees"
  for kind in linden plane spruce; do [ -e "$store/$kind-far.blend" ] || "$run" "$here/../blender/shared_trees.py" "$store" "$kind"; done
}

stage() { "$run" "$here/../blender/building.py" "$out" stage "mirror:$mirror"; }

building() {
  job building plate.exr stage.blend "plate:$plate" "plate-p:$upright" "sunlight:$sun"
  job building seen.npz stage.blend seen
  job building house.blend stage.blend split
  job building shell.exr house.blend "shell:$shell"
  job building house.glb house.blend "trim:$trim"
  job building ground.exr stage.blend "ground:$ground"
  job building garden.glb stage.blend "garden:$garden"
  job building sky.exr stage.blend sky
  job building reflection.exr stage.blend "reflection:$mirror"
}

storey() {
  job storey storey/seen.npz stage.blend seen
  job storey storey/cut.blend stage.blend open
  job storey storey/plate.exr storey/open.blend "plate:$plate" "plate-p:$upright" "sunlight:$sun"
  job storey storey/shell.exr storey/cut.blend "shell:$open"
  job storey storey/house.glb storey/cut.blend "trim:$trim"
  job storey storey/ground.exr storey/open.blend "ground:$court"
}

pack() {
  local b="$page/building" s="$page/storey" count side
  rm -f "$b/scales.json" "$s/scales.json"
  encode light "$out/shell.exr" "$b/shell.avif" --quality 58 --small 2048 --mesh "$out/house.glb"
  encode light "$out/ground.exr" "$b/ground.avif" --quality 50 --small 1536
  encode light "$out/far-land.exr" "$b/far-land.avif" --quality 45 --small 1536
  encode light "$out/far-town.exr" "$b/far-town.avif" --quality 50 --small 1024
  encode light "$out/quay.exr" "$b/quay.avif" --quality 50 --small 768 --mesh "$out/garden.glb"
  encode light "$out/mirror.exr" "$b/mirror.avif" --quality 50 --small 1024
  encode light "$out/reflection.exr" "$b/reflection.avif" --quality 50 --small 1280
  encode light "$out/sky.exr" "$b/sky.avif" --quality 55 --small 2048
  encode leaves "$b/leaves.webp"
  count=$(find "$out/cutouts" -name 'plants-*.exr' | wc -l)
  side=1; while [ $((side * side)) -lt "$count" ]; do side=$((side + 1)); done
  encode sheet "$out/cutouts/plants" "$b/plants.webp" --columns "$side" --rows "$side" --even --side 160
  encode sheet "$out/cutouts/forest" "$b/forest.webp" --columns 3 --rows 1 --side 320
  for kind in linden plane spruce; do encode cards "$out/../../trees/$kind-leaves.png" "$b/$kind.webp"; done
  encode light "$out/storey/shell.exr" "$s/shell.avif" --quality 58 --small 2048 --mesh "$out/storey/house.glb"
  encode light "$out/storey/sky.exr" "$s/sky.avif" --quality 50 --small 1536
  encode light "$out/storey/ground.exr" "$s/ground.avif" --quality 45 --small 1024
  # The page draws dimension lines at rest; tools/lines.mjs takes them from there once everything else is packed.
  # On upright screens the lake fills half the picture, so the still takes it from the page too.
  local ruled=() ruled_p=() lake_p=()
  if [ -e "$out/storey/lines-p.png" ]; then
    ruled=(--lines "$out/storey/lines.png" "$out/storey/bare.png") ruled_p=(--lines "$out/storey/lines-p.png" "$out/storey/bare-p.png")
    lake_p=(--water "$out/lake-p.png" "$out/pale-p.png" "$out/dark-p.png")
  fi
  encode plate "$out/plate.exr" "$b/plate.avif" --exposure 1.8661 --quality 60 --small 1280
  encode plate "$out/storey/plate.exr" "$s/plate.avif" --exposure 1.8661 --quality 60 --small 1280 "${ruled[@]}"
  encode plate "$out/plate-p.exr" "$b/plate-p.avif" --exposure 1.8661 --quality 60 --small 576 "${lake_p[@]}"
  encode plate "$out/storey/plate-p.exr" "$s/plate-p.avif" --exposure 1.8661 --quality 60 --small 576 "${ruled_p[@]}"
  # Without loose pieces under 8 cm, under 30 cm deep in the rooms; the trees keep six of ten leaf cards.
  node "$here/pack.mjs" "$out/house.glb" "$b/house.glb" --small 0.08 --rooms 0.3 --sheet 0.02 --error 0.0002
  node "$here/pack.mjs" "$out/garden.glb" "$b/garden.glb" --small 0.08 --sheet 0.02 --error 0.0001 --position 16 --uv 12 --cards 0.6
  node "$here/pack.mjs" "$out/storey/house.glb" "$s/house.glb" --small 0.01 --sheet 0.02 --error 0.00005
  # Phones show half as many pixels to the metre and measure depth less finely, so their glass sits deeper in its frame.
  node "$here/pack.mjs" "$out/house.glb" "$b/house-s.glb" --small 0.4 --rooms 1.4 --sheet 0.02 --error 0.0005 --recess 0.021
  node "$here/pack.mjs" "$out/garden.glb" "$b/garden-s.glb" --small 0.4 --sheet 0.02 --error 0.0005 --position 16 --uv 11 --cards 0.3 --aside
  node "$here/pack.mjs" "$out/storey/house.glb" "$s/house-s.glb" --small 0.15 --sheet 0.02 --error 0.0005 --recess 0.021
  # What is drawn together must not flicker. The near plane follows the route, so one millimetre is enough (src/world/near.ts).
  for size in "" -s; do
    for file in "$b/house$size.glb" "$s/house$size.glb"; do node "$here/planes.mjs" --gap 0.001 --least 25 "$file"; done
    node "$here/planes.mjs" --gap 0.001 --least 25000 "$b/garden$size.glb"  # Roofs 200 m away may touch over 2.5 m2.
  done
  cp "$out/facts.json" "$b/facts.json"
  cp "$out/storey/facts.json" "$s/facts.json"
  du -ch "$b"/* | tail -1
  du -ch "$s"/* | tail -1
}

for step in "${steps[@]}"; do "$step"; done
