# IFC interoperability benchmark v1

Copy [benchmark.mjs](./benchmark.mjs) alone to a machine with Node.js 20+
and run offline. No packages, repository checkout, network or model downloads
are needed. The generator overwrites the four named files in its output directory.

```sh
node benchmark.mjs generate inputs
node benchmark.mjs score inputs/expected.json
# Replace this example adapter command with your reader.
your-reader-adapter inputs > results.json
node benchmark.mjs score results.json
```

Scoring expected.json checks the CLI only. To measure a reader, open each
generated IFC file independently through that reader. The scorer rebuilds
the oracle from the original model definitions in memory. Editing the
generated expected.json cannot change the score.

## Adapter protocol

Accept one input directory. Read only base.ifc, renumbered.ifc and
reassigned.ifc. Write one UTF-8 JSON document to stdout, diagnostics to
stderr, and exit nonzero on reader failure. See [the full expected
document](./fixtures/expected.json) for the exact shape.

- The top-level object contains integer `version` 1 and object `cases`.
  Each file stem maps to an array of all IfcWall and IfcBeam occurrences.
- Each row contains exactly six fields. `GlobalId` and `Name` are decoded
  IFC strings. `type` is the PascalCase IFC entity name. `storey` is the
  GlobalId of the IfcBuildingStorey referenced by RelatingStructure on
  the occurrence's IfcRelContainedInSpatialStructure.
- Read the occurrence property set named Bench via IfcRelDefinesByProperties.
  Report IfcPropertySingleValue.NominalValue for `Mark` (IfcLabel as a
  string) and `Factor` (IfcReal as a JSON number). Preserve leading zeros,
  punctuation and zero values. Do not convert strings to numbers.
- Row and JSON object key order are immaterial. Each unique GlobalId with
  an exact row match earns one point per file. All nine points and exact
  case and row membership are required to pass. Extra rows fail even if
  all nine expected rows match. The CLI prints passed, matched, total and
  errors as JSON. Mismatches exit 1. Invalid JSON or I/O errors also exit
  nonzero with diagnostics.

The original synthetic IFC4 models have no shapes. Two walls share a name.
Renumbered reverses STEP record order and changes every STEP identifier
while preserving semantics. Reassigned moves a wall and a beam between
storeys and changes a zero factor to a negative value. This tests identity,
reference resolution, containment and typed values within a small subset.
It does not measure speed, certify schema compliance or establish agreement
with any untested implementation.

## Run the included readers

See [the replay instructions](../README.md). The optional integrated command
`node v1/run.mjs` requires all three engines configured as described there.
It generates fresh fixtures, compares them to the pins, removes expected.json
before reading, and checks row reordering and ten corruptions.
