# IFC interoperability replay kit · 1

Start with Node.js 20.11+ and Python 3.10+ on PATH. These commands use no
network, repository checkout or installed libraries. Run from this directory.

```sh
node replay.mjs check
node --test protocol/contract.test.mjs
python3 geometry/smoke.py
```

The first command checks file hashes, regenerates the semantic fixtures,
rescores five saved observations and rejects four placement mutations.
This is evidence replay. To measure an engine, run a reader below.

## Submit a reader result

Give your adapter the three .ifc files in v1/fixtures only. Use the
[adapter guide](protocol/README.md) and [JSON Schema](protocol/results.schema.json).
Keep results outside the kit. Here is an example using an existing Python
environment with IfcOpenShell.

```sh
python3 v1/openshell_adapter.py v1/fixtures > reader.json
node replay.mjs record semantic "IfcOpenShell 0.9.0.post1" reader.json > receipt.json
node replay.mjs verify receipt.json
```

Use your actual engine version or commit and settings in the quoted label.
Send the receipt and kit version to a peer. They can run verify with their own
copy. Receipts include the raw result, manifest SHA-256 and recomputed score.
Exit 0 means pass, 1 means a scored difference, 2 means invalid invocation,
invalid receipt or execution failure. Preserve stdout on failure in CI.
A receipt cannot establish who ran the engine or how they obtained the data.
Review labels and results for private data before sharing.

## Choose a test

- **Semantic** covers three synthetic IFC4 files, two walls and a beam each.
  Check identity, order independence, storeys and typed values. See
  [the benchmark](v1/README.md). The oracle is JavaScript.
- **Authoring tools** import and re-export those files. Follow the
  [round-trip procedure](author/README.md). Record tool build, export
  configuration, warnings and file hashes with the report. The baseline
  smoke uses IfcOpenShell reserialization. No commercial application was tested.
- **Placements** compare a reader to [the Blood oracle](placements/README.md).
  Run record with track placements and the reader's JSON. The precomputed
  reference lets teams score without installing Blood.
- **Volume** measures three walls including a through opening. See
  [geometry](geometry/README.md). Run record with track volume and the
  measurement JSON. The reference uses analytic dimensions.

## Recreate the captured observations

The example run used Node 24.22.3, Python 3.12, IfcOpenShell 0.9.0.post1,
web-ifc 0.0.81 and built IFC-Lite parser/data from checkout
98dcb3cc897b39358a882908d9da5135ac2de1cb. Set IFC to an absolute built
checkout, WEB_IFC to the installed web-ifc directory and IFCOPENSHELL_PYTHON
to your interpreter. PYTHON overrides python3 for the volume scorer.

```sh
node v1/ifc-lite.mjs v1/fixtures > lite.json
node v1/web-ifc.mjs v1/fixtures > web.json
"$IFCOPENSHELL_PYTHON" v1/openshell_adapter.py v1/fixtures > shell.json
node v1/run.mjs
"$IFCOPENSHELL_PYTHON" placements/reader.py placements/fixtures > points.json
"$IFCOPENSHELL_PYTHON" geometry/read_ifcopenshell.py > volumes.json
```

Compare scores rather than serialized row order. Archive SHA-256 must come
from a trusted channel. The manifest detects drift within a copy. It is
unsigned. The kit covers selected cases from the Blood campaign. It makes
no claim of IFC certification, complete engine parity or full campaign replay.

## Distribute a clean copy

From a checkout run `python3 pack.py ../interop-replay.zip` here. The packer
verifies every pinned payload and writes a new deterministic archive without
including local submissions. Use the same revision on both sides. Changes
to documentation or tools also change the suite digest. The kit and original
synthetic files are distributed under [MPL-2.0](LICENSE).

For a public replication report provide the revision, suite digest, OS,
engine build, adapter source or version, command and settings. Say whether
you ran the reader on the IFCs or replayed saved JSON. Include the receipt
or the smallest discrepancy with case and GlobalId. For an authoring tool,
include the export profile and any warnings. Use only these synthetic inputs.
Never include client files, secrets or private paths.
