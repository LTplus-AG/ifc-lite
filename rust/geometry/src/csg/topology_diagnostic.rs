// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Step 1 of #3440: record (never gate) when a mesh `validate_mesh` already
//! accepted fails the closure audit `validate_mesh` has no way to observe.
//! Split out of `csg/mod.rs` to keep the call sites there a one-line addition
//! each (module-size ratchet).

use super::{ClippingProcessor, GroupReject};
use crate::diagnostics::{BoolFailureReason, BoolOp};
use crate::mesh::Mesh;
#[cfg(feature = "csg_manifold_gate")]
use crate::mesh_check::edge_multiplicity_defects;
use crate::mesh_check::ClosureVerdict;

/// Message carried by the [`BoolFailureReason::KernelError`] record this
/// module emits.
///
/// Deliberately NOT a new `BoolFailureReason` variant: `BoolFailureReason` is
/// re-exported from the crate root and is not `#[non_exhaustive]`, so adding a
/// variant is a major break for `ifc-lite-geometry` (cargo-semver-checks
/// `enum_variant_added`) — a heavy price for a counter that changes no
/// geometry. `KernelError` is the crate's free-form catch-all and nothing else
/// in the crate emits it, so today every `KernelError` record IS an
/// open-topology accept.
///
/// This string is the CRATE-INTERNAL discriminator only. It reaches no
/// consumer: `BoolFailureReason::label()` maps every `KernelError(_)` to the
/// constant `"KernelError"`, and every export boundary carries the label, not
/// the payload (`router::diagnostics::first_failure_label`, `failuresByReason`,
/// the wasm console breakdown). So a downstream consumer telling this record
/// apart has "KernelError" and nothing else, which holds only while this
/// module stays the sole emitter. Step 2 of #3440, which makes the check gate,
/// is where a dedicated public variant earns its major and gives consumers
/// something stable to match on.
pub(crate) const OPEN_TOPOLOGY_MESSAGE: &str =
    "open topology: accepted result passed validate_mesh but failed the directed-edge closure audit (#3440 step 1 — informational, non-gating)";

/// What one kernel cut leaves to choose from.
struct CutCandidates {
    cut: Mesh,
    /// Whether `cut` is closed, where that was measured.
    closed: Option<bool>,
    /// The merged cut, where the kernel's closed one was preferred.
    spare: Option<Mesh>,
}

impl ClippingProcessor {
    /// The closure audit both functions below share: `directed_closed` OR the
    /// hairline tolerance, on the 0.1 mm grid measured in THIS processor's
    /// caller unit (`length_unit_scale`). The `processors/boolean` paths cut
    /// in file units, so a millimetre file read on the bare metre grid was
    /// audited at 0.1 µm and its sub-0.1 mm consolidation seams read as tears
    /// (#7982). Metre callers (`length_unit_scale == 1.0`) are unchanged.
    fn closed_or_hairline(&self, mesh: &Mesh) -> bool {
        ClosureVerdict::for_mesh_in_units(mesh, self.length_unit_scale).closed_enough_to_emit()
    }

    /// Consolidate one kernel cut, but keep the cut as the kernel made it when
    /// merging its coplanar faces tears it open.
    ///
    /// Consolidation saves triangles; it may not cost a closed cut, the rule
    /// the prism and rectangular paths already follow (`reconsolidate`,
    /// `consolidate_keeping_closed`). Here the tear is also the NEXT cut's
    /// host: a hairline the eye cannot see misleads its inside test, and a
    /// whole sheet of the wall can stay across a doorway. An
    /// `IfcBooleanResult` along a finely segmented arc tears the same way
    /// (#14933). The diagnostic still uses caller-unit closure. For batched
    /// shells of an opening we also preserve exact edge pairing across
    /// sub-grid seams (#15111). The verdict comes back with the cut, so the
    /// audit does not measure it again.
    ///
    /// The merged cut is handed on as `spare`: whichever check refuses the
    /// kernel's cut (it can carry an edge used more than twice that merging
    /// removes), [`Self::accept_cut`] then still has the one to offer that it
    /// had before this choice existed.
    ///
    /// A boolean step's cut must also survive the source cleanup, as its merged
    /// one must (`consolidate_borrowed`, #8051).
    fn consolidate_cut(&self, raw: Mesh, opening: bool, check_shells: bool) -> CutCandidates {
        if let Some(merged) = self.consolidated(&raw, opening) {
            return self.raw_or_merged(raw, merged, opening, check_shells);
        }
        let closed = Some(self.closed_or_hairline(&raw));
        CutCandidates { cut: raw, closed, spare: None }
    }

    /// The merged cut, unless merging tore it and the raw one stays closed.
    fn raw_or_merged(&self, raw: Mesh, merged: Mesh, opening: bool, check_shells: bool) -> CutCandidates {
        let verdict = ClosureVerdict::for_mesh_in_units(&merged, self.length_unit_scale);
        let closed = verdict.closed_enough_to_emit();
        let torn = !closed
            || (opening
                && (check_shells
                    // A restored thin face can mask a split seam even for one opening (#14657).
                    || !merged.restored_needles.is_empty()
                    || (!verdict.is_directed_closed()
                        && Self::hairline_loses_geometry(&raw, &merged)))
                && Self::opens_shell(&raw, &merged));
        if torn && self.closed_or_hairline(&raw) && (opening || self.stays_closed(&raw, &merged)) {
            return CutCandidates { cut: raw, closed: Some(true), spare: Some(merged) };
        }
        CutCandidates { cut: merged, closed: Some(closed), spare: None }
    }

    /// A dropped sub-200 µm strip can pass the hairline tolerance while still
    /// losing measurable surface area or enclosed volume (#14763). A collinear
    /// T-junction preserves both, so only real geometry loss escalates.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn hairline_loses_geometry(raw: &Mesh, merged: &Mesh) -> bool {
        use crate::mesh_check::{signed_volume_about, surface_area, volume_reference};

        const MAX_RELATIVE_DRIFT: f64 = 1.0e-5;
        let Some(raw_area) = surface_area(raw) else { return false; };
        let Some(merged_area) = surface_area(merged) else { return true; };
        if raw_area > 0.0 && (merged_area - raw_area).abs() > MAX_RELATIVE_DRIFT * raw_area {
            return true;
        }
        let origin = volume_reference(raw);
        let raw_vol = signed_volume_about(raw, &origin);
        let merged_vol = signed_volume_about(merged, &origin);
        !raw_vol.is_finite()
            || !merged_vol.is_finite()
            || (merged_vol - raw_vol).abs() > MAX_RELATIVE_DRIFT * raw_vol.abs()
    }

    /// A merged seam can balance at 0.1 mm yet split again on the next
    /// kernel snap. Require an actual imbalance even after folding signed
    /// zero, then certify the raw triangles and their bit-exact seams.
    fn opens_shell(raw: &Mesh, merged: &Mesh) -> bool {
        use crate::mesh_check::{directed_closed_exact, Degenerate, EdgeLedger, VertexKey};

        let torn = {
            let edges = EdgeLedger::build(merged, VertexKey::BitsZeroFolded, Degenerate::Reject);
            !edges.rejected() && !edges.directed_closed()
        };
        torn && crate::exact_topology::strict_closed_mesh(raw) && directed_closed_exact(raw)
    }

    /// One kernel cut with its faces merged and checked, and whether it is
    /// closed where that had to be measured.
    ///
    /// `check_shells` guards against seams when merging a batch. Only a changed
    /// cut that fits in one arrangement supplies `made_from` for a second cut.
    pub(super) fn accept_cut(
        &self, raw: Mesh, opening: bool, check_shells: bool, made_from: Option<(&Mesh, &[&Mesh])>,
    ) -> Result<(Mesh, Option<bool>), GroupReject> {
        let before = self.failure_count();
        let accepted = self.first_accepted(self.consolidate_cut(raw, opening, check_shells));
        let first = match &accepted {
            _ if !opening => return accepted,
            Ok((cut, closed)) if !cut.is_empty() && *closed != Some(true) => Some(cut),
            Err(GroupReject::GateRejected) => None,
            _ => return accepted,
        };
        match made_from.and_then(|(host, cutters)| self.recut_open_host(first, host, cutters)) {
            Some(again) => {
                self.truncate_failures(before);
                Ok((again, None))
            }
            None => accepted,
        }
    }

    /// The first candidate no check refuses. Where the spare is taken, the
    /// refusal of the first one is no failure of this cut and its record goes:
    /// callers read such a record as "not cut" ([`Self::has_accept_gate_rejection_since`]).
    /// The spare's own tear is still reported.
    fn first_accepted(&self, candidates: CutCandidates) -> Result<(Mesh, Option<bool>), GroupReject> {
        let CutCandidates { cut, closed, spare } = candidates;
        let before = self.failure_count();
        let Some(refused) = self.refuse_cut(&cut) else { return Ok((cut, closed)); };
        if let Some(spare) = spare {
            let after = self.failure_count();
            if self.refuse_cut(&spare).is_none() {
                self.truncate_failures(before);
                // A sub-grid seam can still pass the caller-unit audit.
                let closed = self.closed_or_hairline(&spare);
                return Ok((spare, Some(closed)));
            }
            self.truncate_failures(after);
        }
        Err(refused)
    }

    /// Why this cut cannot be used, with the reason recorded; `None` if it can.
    fn refuse_cut(&self, cut: &Mesh) -> Option<GroupReject> {
        if !cut.is_empty() && !self.validate_mesh(cut) {
            self.record_failure(BoolOp::Difference, BoolFailureReason::KernelOutputInvalid);
            return Some(GroupReject::InvalidOutput);
        }
        self.accept_gates_reject(BoolOp::Difference, cut).then_some(GroupReject::GateRejected)
    }

    /// Run the shared closure audit on a mesh `validate_mesh` already
    /// accepted and, on a torn result, record a failure carrying
    /// [`OPEN_TOPOLOGY_MESSAGE`]. Does NOT change what the caller returns — the mesh already
    /// chosen is unaffected either way; this only adds a diagnostic record.
    ///
    /// The predicate is the analytic prism-cut path's REJECTION gate verbatim
    /// (`prism_cut.rs:2674`, `:2913`): `directed_closed` OR the hairline
    /// tolerance. `directed_closed` alone would record every T-junction
    /// subdivision mismatch, which `prism_cut.rs` documents as something
    /// "tessellated hosts routinely carry" and accepts at every gate — a census
    /// dominated by a class this crate already ruled benign cannot decide the
    /// step-2 flip set, and it would inflate the user-facing failure count.
    ///
    /// Call it on the mesh the op is about to RETURN, never on an
    /// intermediate: a record about a mesh the caller never sees is noise the
    /// census cannot correct for. In `subtract_mesh_many` that means once
    /// after the last chunk, so a rejected group (which returns the host
    /// un-cut before reaching it) still records nothing, as its contract says,
    /// and a group whose early chunk was torn but whose result is closed
    /// leaves no record contradicting the mesh handed back. `union_meshes`
    /// unions pair-by-pair for the same reason: it drives the un-audited
    /// `union_pair` and audits only the mesh it hands back.
    pub(crate) fn record_topology_tear(&self, op: BoolOp, mesh: &Mesh) {
        self.record_known_tear(op, mesh, None);
    }

    /// [`Self::record_topology_tear`] with the verdict on `mesh`, if known.
    pub(super) fn record_known_tear(&self, op: BoolOp, mesh: &Mesh, closed: Option<bool>) {
        if !mesh.is_empty() && !closed.unwrap_or_else(|| self.closed_or_hairline(mesh)) {
            self.record_failure(
                op,
                BoolFailureReason::KernelError(OPEN_TOPOLOGY_MESSAGE.to_string()),
            );
        }
    }

    /// #3440 step 2: the feature-gated accept/reject signal `record_topology_tear`
    /// (above) deliberately withholds. Same predicate, same call-site
    /// discipline (the mesh the op is about to RETURN, never an intermediate),
    /// but on a torn mesh this records the dedicated
    /// [`BoolFailureReason::OpenTopologyRejected`] and returns `true` so the
    /// caller discards the kernel result and falls back exactly like an
    /// existing `KernelOutputInvalid` — the four call sites already have that
    /// fallback wired (`host_mesh.clone()` / `Mesh::new()` / the plain merge),
    /// this just adds one more condition that reaches it.
    ///
    /// Gated behind the crate's own `csg_topology_gate` feature — NOT
    /// `debug_geometry` / `csg_capture` / `observability`. Those three are
    /// already live in production (the native server enables `observability`
    /// via `ifc-lite-processing`; see `geometry/Cargo.toml`), so wiring a
    /// behaviour change through any of them would flip real hosts today. This
    /// feature is enabled by nothing downstream — no crate in the workspace
    /// turns it on — so it exists solely for `cargo test/build --features
    /// csg_topology_gate` runs the census/CI can opt into deliberately.
    ///
    /// Off the default build path ENTIRELY, not merely a runtime flag checked
    /// after the kernel work: the `#[cfg(not(...))]` twin below is the only
    /// body compiled in without the feature, and it never touches `mesh` —
    /// zero cost, not "flag checked, still computed".
    #[cfg(feature = "csg_topology_gate")]
    pub(crate) fn topology_gate_reject(&self, op: BoolOp, mesh: &Mesh) -> bool {
        if mesh.is_empty() || self.closed_or_hairline(mesh) {
            return false;
        }
        self.record_failure(op, BoolFailureReason::OpenTopologyRejected);
        true
    }

    /// Default-build twin of the above: always `false`, no closure predicate
    /// ever runs. See that function's doc for why this is a SEPARATE `cfg`
    /// body rather than one function with an internal `if cfg!(...)`.
    #[cfg(not(feature = "csg_topology_gate"))]
    #[inline(always)]
    pub(crate) fn topology_gate_reject(&self, _op: BoolOp, _mesh: &Mesh) -> bool {
        false
    }

    /// #3440 step 3: the other half of the accept gate, behind its own
    /// `csg_manifold_gate` feature.
    ///
    /// `topology_gate_reject` above reads OPEN edges, and a tessellated host
    /// routinely carries those from T-junction subdivision alone — a
    /// population this crate has documented as largely benign (`prism_cut.rs`
    /// accepts exactly that class at every one of its own gates). This one
    /// reads a strictly different defect class:
    /// [`edge_multiplicity_defects`], the per-edge UNSIGNED use count that a
    /// signed closure tally cannot represent at all.
    ///
    /// That distinction is why this looked like the reading that COULD gate
    /// by default, and it is a separate feature from its sibling so a census
    /// can attribute a flip to one class rather than to whichever gate fired
    /// first. A T-junction leaves edges used ONCE, which this predicate
    /// ignores. An
    /// edge used four times, or twice the same way round, is not something a
    /// differently-subdivided shared boundary can produce — it is a doubled
    /// skin, a fin, or a flipped neighbour. Neither `validate_mesh` (finite +
    /// in-bounds) nor `directed_closed` (signed, so 2-forward/2-reverse
    /// cancels to zero) can observe it, which is precisely the silent-accept
    /// this issue is about.
    ///
    /// Called on the mesh the op is about to RETURN — and, in
    /// `subtract_mesh_many`, on each chunk's intermediate too, because that
    /// intermediate BECOMES the next chunk's host. A non-manifold operand
    /// would corrupt every subtraction after it, so a gate that waited for the
    /// final mesh would be reporting damage it could have prevented. That is
    /// the same reason `validate_mesh` runs per chunk there, and it is a
    /// genuine difference from `record_topology_tear`, which is purely
    /// informational and so must NOT speak about a mesh the caller never sees.
    /// On a hit it records
    /// [`BoolFailureReason::NonManifoldRejected`] and returns `true`, so the
    /// caller discards the kernel result and falls back exactly like an
    /// existing `KernelOutputInvalid` — un-cut host, empty mesh, or plain
    /// merge, whichever that site already does. Never an `Err`: the element
    /// keeps its geometry, it just keeps the UN-cut version, with a diagnostic
    /// saying so.
    ///
    /// It is NOT on by default, and the reason is measured rather than
    /// cautious: rejecting a torn result only helps if what replaces it is
    /// better, and on this repo's own pinned quality fixtures the fallback is
    /// worse than the tear. The measurement itself — corpus reach, and the
    /// per-fixture regressions — is stated ONCE, on the `csg_manifold_gate`
    /// feature in `rust/geometry/Cargo.toml`. Do not copy the numbers here:
    /// they move when the fallback path is fixed, and a second copy is a
    /// second thing to keep true.
    #[cfg(feature = "csg_manifold_gate")]
    pub(crate) fn manifold_gate_reject(&self, op: BoolOp, mesh: &Mesh) -> bool {
        if mesh.is_empty() {
            return false;
        }
        let defects = edge_multiplicity_defects(mesh);
        if defects.is_clean() {
            return false;
        }
        self.record_failure(
            op,
            BoolFailureReason::NonManifoldRejected {
                over_used: defects.over_used,
                same_direction: defects.same_direction,
            },
        );
        true
    }

    /// Default-build twin of the above: always `false`, and the multiplicity
    /// sweep never runs. A separate `cfg` body rather than an internal
    /// `if cfg!(...)`, for the same zero-cost reason its sibling gives.
    #[cfg(not(feature = "csg_manifold_gate"))]
    #[inline(always)]
    pub(crate) fn manifold_gate_reject(&self, _op: BoolOp, _mesh: &Mesh) -> bool {
        false
    }

    /// Run BOTH accept gates over `mesh` and report whether either rejected
    /// it. The single entry point every accept path uses, so the rule below is
    /// stated once instead of being re-derived at each site.
    ///
    /// `|`, not `||`, and that is the whole reason this is a function rather
    /// than three lines repeated at four call sites. The two gates read
    /// different defect classes behind different features and each records its
    /// own `BoolFailureReason`; a short-circuit would silently drop the second
    /// one's record whenever the first fired. The census that decides whether
    /// either may ever be default-on has to attribute a rejection to a class,
    /// which it cannot do if one gate's verdict depends on the other's.
    /// Written here, that cannot be "tidied" into `||` at one site only.
    ///
    /// With neither feature on, both operands are the always-`false` stubs and
    /// this compiles away to `false`, exactly as the two do individually.
    ///
    /// What this buys is the FAILURE LIST, not the label. With both features
    /// on, a mesh that trips both records two `BoolFailure`s and
    /// `router::diagnostics::first_failure_label` still names only
    /// `failures[0]` — which, since the manifold gate is called first here, is
    /// `NonManifoldRejected` even for a mesh whose open topology is the more
    /// interesting half. A census that wants the split has to read
    /// `take_csg_failures`, which is the channel it already reads. No build in
    /// the workspace enables both today; this is a note for the one that does.
    pub(crate) fn accept_gates_reject(&self, op: BoolOp, mesh: &Mesh) -> bool {
        let manifold_rejected = self.manifold_gate_reject(op, mesh);
        let topology_rejected = self.topology_gate_reject(op, mesh);
        manifold_rejected | topology_rejected
    }

    /// #3919: whether any failure recorded since `since` (a prior
    /// `failure_count()`) was an accept-gate rejection
    /// (`OpenTopologyRejected` / `NonManifoldRejected`). For a caller that no
    /// longer holds the `GroupCut` outcome: `resolve_single_cutter_subtract`
    /// sits behind `subtract_checked`, which folds every unusable result into
    /// `None`.
    pub(crate) fn has_accept_gate_rejection_since(&self, since: usize) -> bool {
        let failures = self.failures.borrow();
        let since = since.min(failures.len());
        failures[since..].iter().any(|f| {
            matches!(
                f.reason,
                BoolFailureReason::OpenTopologyRejected
                    | BoolFailureReason::NonManifoldRejected { .. }
            )
        })
    }
}

#[cfg(test)]
#[path = "cut_candidates_tests.rs"]
mod cut_candidates_tests;
