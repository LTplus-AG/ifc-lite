# Offline authoring-tool round trip

Open each IFC in [the v1 fixtures](../v1/fixtures/) independently in the authoring
tool and export IFC4 to a separate directory. Preserve GlobalIds, storey
containment and occurrence properties. Keep the original filenames exactly,
including case. The directory must contain only these three IFC files at its
top level. Non-IFC files are ignored.

- `base.ifc`
- `renumbered.ifc`
- `reassigned.ifc`

From this directory, with Node.js 20+ on PATH and Python with IfcOpenShell, run

```sh
PYTHON=python3
"$PYTHON" -B check.py /path/to/vendor-exports
"$PYTHON" -B test_check.py
```

The checker reads originals and exports through [the adapter](../v1/openshell_adapter.py)
and scores each with [the v1 oracle](../v1/benchmark.mjs). It needs write access
here for temporary JSON. It never edits the IFC files or uses the network.
Exit zero means the original baseline and exports both passed, including
exact row membership. Any loss, invalid input or execution error exits nonzero.

For changed rows, use the filename and GlobalId to locate the occurrence.
`storey` is the containing storey's GlobalId. `Mark` and `Factor` come from
the Bench property set. Missing and unexpected IDs together can indicate
regenerated IDs or changed entity classes. If the adapter cannot read a
complete result, the checker reports structural problems where possible and
gives no partial score.

The smoke test writes fresh IFCs via IfcOpenShell, then checks loss of leading
zeros, a missing nominal value and a renamed file. It establishes checker
behavior only. A pass measures v1 wall and beam rows, not geometry, full IFC
validity or proof that a vendor tool performed an export. The base and
renumbered cases are semantically identical, so their contents cannot
distinguish a swap.

## Bonsai reproduction

From this directory use an isolated Blender profile with the Bonsai extension
installed under blender_org. Use an empty export directory and one process
per input. The script deletes factory scene objects in that disposable
process. It refuses interactive sessions and existing output files.

```sh
mkdir exports
for case in base renumbered reassigned; do
  blender --background --factory-startup --offline-mode --disable-autoexec \
    --python-exit-code 1 --python "$PWD/bonsai.py" -- \
    "$PWD/../v1/fixtures/$case.ifc" "$PWD/exports/$case.ifc" || exit 1
done
python3 -B check.py exports
```

Local reproduction with Blender 5.2.3 LTS and Bonsai 0.9.0-post1 linked all
nine elements and matched all nine semantic rows after save-as. This uses
Bonsai's native IFC project model and shares IfcOpenShell with the checker.
It does not demonstrate reconstruction from geometry or an independent vendor run.
