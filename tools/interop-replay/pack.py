# SPDX-License-Identifier: MPL-2.0
"""Package the exact manifest files without local outputs or timestamps."""
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile, ZipInfo, ZIP_STORED

root = Path(__file__).resolve().parent
manifest = (root / "manifest.json").read_bytes()
files = {}
for name, expected in json.loads(manifest).items():
    data = (root / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"Changed file {name}")
    files[name] = data
files["manifest.json"] = manifest
output = Path(sys.argv[1])
with ZipFile(output, "x", compression=ZIP_STORED) as archive:
    for name, data in sorted(files.items()):
        info = ZipInfo("interop-replay/" + name)
        info.create_system = 3
        info.external_attr = 0o100644 << 16
        archive.writestr(info, data)
print(hashlib.sha256(output.read_bytes()).hexdigest(), output)
