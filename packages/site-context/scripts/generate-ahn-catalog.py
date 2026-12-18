# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.


"""Generate the compact AHN4 catalogue from downloaded PDOK ATOM and index files."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET

ATOM = "{http://www.w3.org/2005/Atom}"
DIRECTORY = "https://service.pdok.nl/rws/actueel-hoogtebestand-nederland/atom/downloads/dtm_05m/"
SHEET = re.compile(r"^M_[A-Z0-9]+$")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("atom", type=Path)
    args.add_argument("index", type=Path)
    args.add_argument("revision")
    args.add_argument("output", type=Path)
    options = args.parse_args()
    atom, index = options.atom.read_bytes(), options.index.read_bytes()
    entries = {}
    for link in ET.fromstring(atom).iter(f"{ATOM}link"):
        attrs = link.attrib
        if attrs.get("rel") != "section":
            continue
        href = attrs["href"]
        require(href.startswith(DIRECTORY) and href.endswith(".tif"), f"Unexpected COG URL: {href}")
        key = href[len(DIRECTORY):-4]
        require(SHEET.fullmatch(key) and key not in entries, f"Invalid or duplicate sheet: {key}")
        entries[key] = attrs

    geodata = json.loads(index)
    require(geodata["crs"]["properties"]["name"] == "urn:ogc:def:crs:EPSG::28992", "Expected RD New index")
    rows, seen_keys, seen_locations = [], set(), set()
    for feature in geodata["features"]:
        properties, geometry = feature["properties"], feature["geometry"]
        key = properties["kaartbladNr"]
        attrs = entries[key]
        length = int(properties["length"])
        require(key not in seen_keys and 0 < length <= 10**9 and length == int(attrs["length"]), f"Inconsistent object pin: {key}")
        require(geometry["type"] == "Polygon" and len(geometry["coordinates"]) == 1, f"Unexpected footprint: {key}")
        ring = list(map(tuple, geometry["coordinates"][0]))
        west, south = map(min, zip(*ring))
        corners = {(x, y) for x in (west, west + 5000) for y in (south, south + 6250)}
        require(len(ring) == 5 and ring[0] == ring[-1] and set(ring) == corners, f"Unexpected footprint: {key}")
        require(west % 5000 == south % 6250 == 0 and (west, south) not in seen_locations, f"Misaligned or overlapping sheet: {key}")
        w, s, e, n = map(float, attrs["bbox"].split())
        require(2 <= w < e <= 8 and 50 <= s < n <= 56, f"Unexpected WGS84 bounds: {key}")
        seen_keys.add(key)
        seen_locations.add((west, south))
        rows.append([key, west, south, length, w, s, e, n])
    require(bool(rows) and seen_keys == entries.keys(), "ATOM and RD New sheet index differ")

    header = {
        "revision": options.revision,
        "atomSha256": hashlib.sha256(atom).hexdigest(),
        "indexSha256": hashlib.sha256(index).hexdigest(),
        "columns": ["id", "rdWest", "rdSouth", "byteLength", "wgs84West", "wgs84South", "wgs84East", "wgs84North"],
    }
    tile_lines = ",\n".join("    " + json.dumps(row, separators=(",", ":")) for row in sorted(rows))
    options.output.write_text(json.dumps(header, indent=2)[:-2] + ',\n  "tiles": [\n' + tile_lines + "\n  ]\n}\n")


if __name__ == "__main__":
    main()
