# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
"""Downloads the CC0 Poly Haven files the room and the steel connection use. python3 space_fetch.py TARGET_DIR"""
import json
import os
import sys
import urllib.request

MODELS = ["modern_arm_chair_01", "metal_stool_02", "desk_lamp_arm_01", "stationery_supplies", "potted_plant_02", "measuring_tape_01",
          "planter_pot_clay"]
TEXTURES = ["laminate_floor_02", "concrete_wall_008", "oak_veneer_04", "hinoki_planks", "poly_wool_herringbone"]
MAPS = {"Diffuse": "jpg", "nor_gl": "jpg", "Rough": "jpg"}
AGENT = {"User-Agent": "asset-fetch/1.0"}


def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=AGENT), timeout=120).read()


def save(url, path):
    if os.path.exists(path):
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = get(url)
    with open(path, "wb") as f:
        f.write(data)
    print(f"{len(data) / 1e6:6.2f} MB {path}")


target = sys.argv[1]
for name in MODELS:
    listing = json.loads(get(f"https://api.polyhaven.com/files/{name}"))
    if "gltf" not in listing:
        print(f"no glTF for {name}: {sorted(listing)}")
        continue
    files = listing["gltf"]
    entry = files.get("2k", files.get("1k"))["gltf"]
    save(entry["url"], f"{target}/models/{name}/{name}.gltf")
    for path, item in entry["include"].items():
        if ".." in path or path.startswith("/"):
            raise ValueError(path)
        save(item["url"], f"{target}/models/{name}/{path}")
for name in TEXTURES:
    files = json.loads(get(f"https://api.polyhaven.com/files/{name}"))
    for key, ext in MAPS.items():
        if key in files:
            save(files[key]["2k"][ext]["url"], f"{target}/tex/{name}_{key}.{ext}")
for name in ["pizzo_pernice"]:
    save(json.loads(get(f"https://api.polyhaven.com/files/{name}"))["hdri"]["4k"]["hdr"]["url"], f"{target}/hdri/{name}_4k.hdr")
