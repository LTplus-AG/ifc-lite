#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Dry run of order.mjs with software rendering; its times never count. Run from a checkout with node_modules.
#   bash order-dry.sh <main build> <change build> <model.ifc> <pairs> <frames> <new empty output folder>
# Exits non-zero if WebGPU is missing or a frame was not measured.
set -euo pipefail
[ $# -eq 6 ] || { sed -n '7,8p' "$0" >&2; exit 2; }
exec node "$(dirname "$0")/order.mjs" --dry --main "$1" --change "$2" --pictures "$3" --timed "$3" --pairs "$4" --frames "$5" --out "$6"
