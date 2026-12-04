#!/usr/bin/env bash
# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Fail when a glibc-linked binary needs a GLIBC_x.y symbol version above the
# baseline it promises to run on (#12658).
#
#   scripts/check-glibc-baseline.sh <binary> <max-glibc-version>
#
# Reads the binary's version-needs section with readelf, which handles any
# ELF architecture, so a cross-built aarch64 binary is checked on an x86_64
# runner. A binary with no GLIBC requirement at all fails too: for a
# *-linux-gnu build that means the wrong file was checked.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: $0 <binary> <max-glibc-version>" >&2
  exit 2
fi
bin="$1"
max="$2"

version_info="$(readelf --version-info --wide "$bin")"
needed="$(printf '%s\n' "$version_info" | { grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' || true; } | sed 's/^GLIBC_//' | sort -uV)"
if [ -z "$needed" ]; then
  echo "ERROR: $bin requires no GLIBC symbol version; is it a glibc-linked binary?" >&2
  exit 1
fi

highest="$(printf '%s\n' "$needed" | tail -n 1)"
echo "$bin needs GLIBC up to $highest (baseline $max)"
if [ "$(printf '%s\n%s\n' "$highest" "$max" | sort -V | tail -n 1)" != "$max" ]; then
  echo "ERROR: $bin requires GLIBC_$highest, above the GLIBC_$max baseline. Symbols above it:" >&2
  readelf --dyn-syms --wide "$bin" | grep -E 'GLIBC_[0-9.]+' | while read -r line; do
    v="$(printf '%s\n' "$line" | grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' | head -n 1 | sed 's/^GLIBC_//')"
    if [ "$(printf '%s\n%s\n' "$v" "$max" | sort -V | tail -n 1)" != "$max" ]; then
      printf '  %s\n' "$line" >&2
    fi
  done
  exit 1
fi
