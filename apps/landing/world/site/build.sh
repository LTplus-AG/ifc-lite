#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Builds the files of the site and city stops from Swiss open data: site/build.sh WORK_DIR [step ...]
# Steps: country light pack models quarter outlook. The full run is all of them, in this order.
# GEO_DATA holds the downloads (see city/frame.py), PYTHON an interpreter with numpy, scipy, opencv,
# trimesh, shapely, fiona, pyogrio, Pillow and OpenEXR, BLENDER the Blender 4.5 executable.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
public="$here/../../public/world"
work="$1"; shift
python="${PYTHON:-python3}"
mkdir -p "$work/site" "$work/city" "$public/site" "$public/city"
[ $# -gt 0 ] || set -- country light pack models quarter outlook
for step in "$@"; do
  case "$step" in
    country) "$python" "$here/relief.py" "$work/site"; "$python" "$here/lights.py" "$work/site" ;;
    light) for ring in wide alps mid near home; do "$here/../tools/blender.sh" "$here/light.py" "$work/site" "$ring"; done ;;
    pack) "$python" "$here/pack.py" "$work/site" "$public/site" ;;
    models) for name in wide alps mid near home lakes; do case $name in wide|alps|mid) bits=13 ;; *) bits=14 ;; esac; node "$here/glb.mjs" "$work/site/$name-raw.glb" "$public/site/$name.glb" $bits; done ;;
    quarter)
      "$python" "$here/../city/facade.py" "$public/city" "$work/city"
      "$python" "$here/../city/quarter.py" "$work/city" "$public/city"
      for name in land houses houses-s suburbs; do node "$here/glb.mjs" "$work/city/$name-raw.glb" "$public/city/$name.glb" 14; done ;;
    outlook) "$python" "$here/../city/outlook_parts.py" "$work/site" "$work/city" ;;
    *) echo "unknown step $step" >&2; exit 2 ;;
  esac
done
