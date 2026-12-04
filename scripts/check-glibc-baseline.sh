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
#
# Used by server-binaries.yml and cache-cli-binaries.yml. The cache CLI
# workflow runs only on release and dispatch, so after changing this script,
# dispatch it on the branch as well.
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

# True when version $1 sorts above version $2.
above() { [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" != "$2" ]; }

status=0

highest="$(printf '%s\n' "$needed" | tail -n 1)"
echo "$bin needs GLIBC up to $highest (baseline $max)"
if above "$highest" "$max"; then
  echo "ERROR: $bin requires GLIBC_$highest, above the GLIBC_$max baseline. Symbols above it:" >&2
  symbols="$(readelf --dyn-syms --wide "$bin")"
  for v in $needed; do
    if above "$v" "$max"; then
      printf '%s\n' "$symbols" | grep -F "@GLIBC_$v " | sed 's/^/  /' >&2 \
        || echo "  (no symbol matched GLIBC_$v; inspect readelf --dyn-syms $bin)" >&2
    fi
  done
  status=1
fi

# GLIBC_ABI_* tags carry no number, and ld.so on a glibc that predates one
# rejects the binary just the same. A tag this gate cannot date fails.
for tag in $(printf '%s\n' "$version_info" | { grep -oE 'GLIBC_ABI_[A-Z0-9_]+' || true; } | sort -u); do
  case "$tag" in
    GLIBC_ABI_DT_RELR) since=2.36 ;;
    *) since= ;;
  esac
  if [ -z "$since" ]; then
    echo "ERROR: $bin requires $tag, which this gate cannot date against the GLIBC_$max baseline" >&2
    status=1
  elif above "$since" "$max"; then
    echo "ERROR: $bin requires $tag (glibc $since), above the GLIBC_$max baseline" >&2
    status=1
  fi
done

exit "$status"
