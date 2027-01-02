# IFC4 wall volume replay

Copy this directory anywhere. The scorer and smoke test use only Python 3.8+
and its standard library. Run the commands from this directory.

## Reader contract

Open `solids.ifc` with opening subtraction enabled. Measure each wall's net
solid volume in cubic metres from the resulting geometry. For a closed,
consistently wound triangle mesh, sum the signed tetrahedron volumes and take
the absolute value of the total. Exclude the separate opening geometry.

Return one UTF-8 JSON object like `measurements.json`. Set `reader` to your
reader name and version. Supply exactly one object per wall in `walls`, in any
order, with integer `step_id` (the STEP number without #) and finite numeric
`volume_m3`. Keep enough precision to score within 0.0001 m³ per wall.

```sh
python3 score.py measurements.json
python3 smoke.py
```

Replace the sample path with your report. The scorer prints JSON and exits
0 when all absolute errors are at most 0.0001 m³, 1 for volume discrepancies,
or 2 for unreadable or invalid reports. The smoke test checks the sample,
the inclusive tolerance boundary, a missed opening, missing and duplicate IDs.

To reproduce the sample with an existing IfcOpenShell environment, run

```sh
python3 read_ifcopenshell.py > reader.json
python3 score.py reader.json
```

## Analytic reference

The fixture is the unchanged output of `batch(1, 3).bytes` from the platform
solids lane (`lanes/solids/models.mjs`). All walls share a bounding box of
5.875 × 0.96875 × 3.875 m. Let B be its volume.

| STEP ID | Profile | Net volume (m³) |
| --- | --- | --- |
| #19 | Right triangle | B / 2 |
| #34 | L with one quadrant removed | 3B / 4 |
| #42 | Rectangle with a through window | B − 1.5 × 1.75 × 0.96875 |

Only net volume is scored. Equal volumes alone cannot verify placement,
mesh topology, winding or the exact position of the opening.
