# Rebuild the Blood placement reference

From the kit root, set BLOOD to an absolute Blood 0.0.26 executable or put
blood on PATH. The compiler and its standard store are external dependencies.
The recorded run used build 26b18274, store 33f2e756. No verifier package is
needed. Use a fresh output directory.

```sh
node placements/rebuild.mjs rebuilt
diff -r placements/fixtures rebuilt
python3 placements/reader.py rebuilt > placements-result.json
node placements/score.mjs placements-result.json
```

The Python example requires IfcOpenShell. For another engine read each of
m.ifc, cm.ifc and mm.ifc independently. Use the JSON structure in
fixtures/expected.json. Each unit maps to a scale in metres per project unit
and walls keyed by GlobalId. For each wall return its containing storey's
GlobalId and all box corners as global IFC Z-up XYZ triples in metres.
Duplicate vertices and arbitrary order are allowed. Omit tessellation
interior points. Both missing corners and stray points fail. The Euclidean
tolerance is 0.00001 project units. Keys and scales are exact.

The same deterministic generator writes STEP and integer inputs to Blood.
Blood composes up to six local placements using rational rotations and
reverses containment edges. The runner converts its viewer axes to IFC axes.
This tests coordinates and containment on 63 boxes per file. Blood does
not parse these files. The reference shares the case design with the writer,
so a shared design error is possible. No topology or georeferencing claim.
