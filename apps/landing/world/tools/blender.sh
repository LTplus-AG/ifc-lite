#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Runs one of the world's Blender scripts headless: tools/blender.sh SCRIPT.py [args...]
# BLENDER names the executable; a Windows blender.exe works from WSL (paths are converted).
set -euo pipefail
blender="${BLENDER:-blender}"
script="$1"; shift
convert() { case "$blender" in *.exe) if [ -e "$1" ]; then wslpath -w "$1"; else printf '%s' "$1"; fi ;; *) printf '%s' "$1" ;; esac; }
args=()
for a in "$@"; do args+=("$(convert "$a")"); done
exec "$blender" -b --factory-startup --python-exit-code 1 --python "$(convert "$script")" -- "${args[@]}"
