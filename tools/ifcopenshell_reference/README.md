# IfcOpenShell differential parity harness

Out-of-band tooling: NOT a pnpm workspace package, NOT a Cargo workspace
member. It builds and runs only when its own CI jobs or a developer invoke
it. The geometry kernel's correctness was previously anchored to six numbers
hand-copied from one pip 0.8.2 run; this harness replaces them with a live,
re-runnable differential against the latest stable reference engine.

## Layout

- `canonical.py` - every stat both sides report (bbox, tri/vertex counts,
signed volume, watertightness), computed from plain vertex/face arrays so
  the comparison measures geometry, never stat-computation differences.
  Known-answer unit tests in `test_harness.py` (stdlib unittest), including
  an `EndToEndFaultInjection` suite that perturbs an in-memory copy of a
  real committed reference dump and asserts `compare.py` actually exits
  non-zero - proof the "quick" CI lane's red path has teeth, not just that
  `classify()` is correct in isolation.
- `dump_reference.py` - canonical per-element JSON from the installed
  IfcOpenShell (world coords + welded, matching the provenance of the old
  baked constants). Engine failures become first-class `skip:<reason>` rows.
- `dump_ifclite.py` - the same schema from the shipped `ifclite_geom`
  binding (already welded, absolute-world, Z-up metres - apples-to-apples
  by construction; zero new kernel code).
- `compare.py` - joins by express id and classifies every element:
  `MATCH / MISMATCH / IFCLITE_ONLY / REFERENCE_ONLY / BOTH_SKIP`.
- `allowlist.json` - reviewed, accepted divergences with investigation
  notes; allowlisted rows report but do not fail.
- `reference/` - committed reference JSON for the hard corpus, generated
  with the recorded engine version. Refreshing committed references is an
  explicit, reviewed change.
- `reference_validation.py` / `reference_worker.py` - the owned-process
  reference conversion and log capture described under #7723 below.
- Cost parity (#4859): `dump_reference_cost.py` (IfcOpenShell side),
  `dump_ifclite_cost.mjs` (the `@ifc-lite/parser` cost read model),
  `compare_cost.py`, with committed references in `reference_cost/` and
  inputs in `cost_fixtures/`.
- Independent checkers that package tests call through the same IfcOpenShell
  environment: `validate_export.py` (STEP/IFC export schema conformance),
  `check_alignment.py`, `check_vertical.py` and `check_referents.py` (LandXML
  to IFC4X3 alignments), `check_terrain_texture.py`, `structural_axes.py`,
  `compare_surface.py`, `finite_coverage.py` and the `probe_*.py` scripts.
- `Dockerfile` - a container with the reference engine.

## Gating policy (calibrated on real models, see compare.py docstring)

METRIC truth gates; topology is advisory. bbox within 1 mm and volume within
1% (both-closed, and only when physically plausible - a reported volume
exceeding its own bbox volume is a mixed-winding artifact and downgrades to
advisory). Triangle/vertex counts never gate: the engines legitimately
triangulate identical solids at different densities (duplex wall #5448 is
92 vs 308 triangles with identical bbox and volumes agreeing to 0.001%).

Signed volume uses one local bounds centre and compensated summation to avoid
world-origin cancellation at survey coordinates (#6533). A physical volume is
reported only for a closed mesh whose shared edges are traversed in opposite
directions. The `closed` flag retains its undirected edge-pairing meaning;
inconsistent winding yields `volume: null` and a `volume-unverifiable` advisory.
Global winding reversal preserves absolute volume. Open meshes still have no
volume evidence, and the bbox and 1% usable-volume gates are unchanged.

The [survey-volume evidence](https://github.com/LTplus-AG/ifc-lite/blob/f98785c722/tools/ifcopenshell_reference/evidence/survey-volume-6533.json) records the actual
Revit `rvt01.ifc` host #10191 replay using pinned IfcOpenShell 0.8.5, fixture and
geometry hashes, four quick-lane fixture checks, and independent negative
controls. The existing unittest entry point runs all new known-answer tests.
The two swept-disk references were regenerated with that engine: only their
volume eligibility and engine provenance changed. Their inconsistently wound
end caps are not a physical-volume oracle; no arbitrary recentered volume was
accepted. The full downloaded reference corpus was not regenerated here.

## Running locally

```bash
python3 -m venv .venv && .venv/bin/pip install --upgrade -r requirements.lock
# build + install the ifclite_geom wheel
.venv/bin/pip install maturin && .venv/bin/maturin build --release \
    -m ../../rust/python/Cargo.toml -o /tmp/wheels && .venv/bin/pip install /tmp/wheels/*.whl

.venv/bin/python -m unittest test_harness
.venv/bin/python dump_ifclite.py <model.ifc> --out-dir /tmp/lite
.venv/bin/python compare.py --reference reference/<model>.reference.json \
    --ifclite /tmp/lite/<model>.ifclite.json --allowlist allowlist.json
```

To replay #6533 after fetching `tests/models/various/rvt01.ifc` with `pnpm fixtures`,
run from this directory with the reference engine installed:

```python
import hashlib
from pathlib import Path
import ifcopenshell, ifcopenshell.geom
import canonical

path = Path("../../tests/models/various/rvt01.ifc")
assert hashlib.sha256(path.read_bytes()).hexdigest() == "a83e9aacb43c7f82955ee3ba650ec66dc24af552924ec058e1b0c49a76180ee6"
model = ifcopenshell.open(str(path))
host = model.by_id(10191)
for disable_openings in (False, True):
    settings = ifcopenshell.geom.settings()
    settings.set(settings.USE_WORLD_COORDS, True)
    settings.set(settings.WELD_VERTICES, True)
    settings.set(settings.DISABLE_OPENING_SUBTRACTIONS, disable_openings)
    shape = ifcopenshell.geom.create_shape(settings, host)
    vertices, faces = list(shape.geometry.verts), list(shape.geometry.faces)
    print(disable_openings, canonical.element_record(host.id(), host.is_a(), vertices, faces))
```

Regenerating the committed reference (engine update or intentional acceptance):

```bash
.venv/bin/python dump_reference.py <models...> --out-dir reference/
```

## IFC geometry spec probes

`spec_probes/` contains minimal IFC4 and IFC4X3 files. The
`expectations.json` entries join by IFC GlobalId and document the IFC
definition or analytic derivation behind each expected result. One probe
passes when all checks for its element pass. Bounds, volume and area use
world metres, cubic metres and square metres. The volume and outward
orientation checks require a coherently wound closed mesh. Colour checks
compare the RGB(A) values actually used by faces, independent of palette order.

```bash
.venv/bin/python -m unittest test_score_probes
.venv/bin/python score_probes.py --json /tmp/spec-probes.json
.venv/bin/python score_probes.py --reference
```

The geometry-gated quick lane scores the installed native wheel at medium
tessellation quality. The scorer unsets `IFC_LITE_LOCAL_FRAME` before loading
the binding and checks the opening fixture's RTC offset. A failed control or
promoted probe fails CI. An `xfail` probe that passes also fails CI until its
tag is removed. Each defect class has its own kebab-case tag. IfcOpenShell
provides an optional advisory comparison with the same expected values.

## CI

Both lanes live in the `IfcOpenShell parity` workflow
(`.github/workflows/ifcopenshell-parity.yml`).

- Per-PR (`quick` job): ifc-lite side only vs the committed
  reference over the IN-TREE fixtures (no fixture download, no reference
  engine install). Catches kernel drift on every geometry-affecting PR.
- Nightly (`full` job): installs the latest stable engine, runs the
  full committed corpus (fetched fixtures included), regenerates reference
  dumps to detect reference-staleness, and uploads the diff reports.
- Cost parity: `cost-quick` on PRs and merge-queue batches (in-tree fixture
  against the committed `reference_cost/`; needs the WASM toolchain) and
  `cost-full` outside PRs against the latest stable engine.

IfcOpenShell is deliberately unpinned in `requirements.lock` (#7732). CI
upgrades it on installation, so each run uses the latest stable PyPI release;
prereleases require an explicit opt-in. Canonical dumps and diagnostic receipts
record the actual engine version. The worker must match the installed package,
and surface caches must match the running engine before reuse. Historical
evidence retains its original version. The nightly lane runs the reference
validation and comparator tests against the installed engine before replaying
the corpus. An engine upgrade does not relax the
diagnostic or geometry checks: terminal Boolean failures, unknown errors and
incomplete logs still refuse publication. CI uploads reference logs and receipts
even when admission fails before comparison reports exist.

## Rejecting invalid Boolean references (#7723)

Fresh geometry exports run in a private worker that parses each model once.
The worker owns IfcOpenShell's process-global detailed JSON logger and retains
native stdout/stderr per conversion. It copies each shape's children while
the owning shape is alive. A terminal Boolean retry failure or explicit
invalid-operand fallback refuses the reference, even when the engine returns
a nonempty mesh. A transient failed retry or a valid disjoint Boolean no-op
alone does not refuse it. Other engine errors and incomplete JSON diagnostics
remain unresolved. No geometry settings or comparison tolerances change.

Use a fresh output directory. Each model gets a `.reference-diagnostics/`
sidecar directory containing raw logs, copied arrays and a hash-bound receipt.
The companion `.reference-validation.json` binds the canonical file and the
completed diagnostic receipt without changing canonical geometry-stat bytes.
A conversion has a 120-second deadline and a 32 MiB diagnostic bound; the
parent retires and reaps only its own worker on failure. `dump_reference.py`
returns **2** and does not publish that model's canonical reference after an
invalid or unresolved conversion. Ordinary shape-conversion exceptions retain
the existing explicit skip records. The uncached reporter surface CLI uses
the same check and writes `passed: false`, `planes: []` and an explicit
reference status before returning 2. Cached historical references are not
retroactively certified by this check.

Arrays returned by a session are provisional: publish them only after its
context exits successfully. After the worker exits, the final admission
barrier checks every complete conversion, initialization and stderr log;
late native output cannot escape validation. Sidecar call hashes describe
these final retained bytes, with initial observed hashes kept separately.

The absence of terminal engine diagnostics is necessary, not sufficient, for
a trustworthy reference. The tool does not prove IFC intent or Boolean success
from mesh counts, reference/base equality, or silence. The captured failure
and positive control are documented in [fixtures/7723](fixtures/7723/README.md).
