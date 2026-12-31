// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The existing #7292 proposal pipeline, with #6940's separate-surface guard before writes.
use super::{diag, incidence, selection, source_axes, transversal, separate_incidence};
use super::axis_rescue::{complete_axis_rescue, AxisPlane};
use super::lift::{exact_axis_plane_foot, exact_on_plane_weld};
use super::selection::Face;
use crate::kernel::{arrangement::Tri, near_band::NearBand};

/// Most entries the exact contacts of one operand's vertices may hold (2 MiB).
/// A vertex past it is asked for its contacts again by the guard.
const MAX_CONTACTS: usize = 1 << 18;

/// What the search over the host's faces found for one vertex position.
struct Selected<'a> {
    best: Option<(f64, &'a Face)>,
    /// The faces it is exactly on, for the guard. `None` if not kept.
    on: Option<Vec<usize>>,
    /// The guard's last answer for a move from here: the target, and whether
    /// it keeps the move.
    answer: Option<([u64; 3], bool)>,
}

pub(super) fn promote<const KEEP_INCIDENCE: bool, const FINITE_INCIDENCE: bool>(
    cutter: &mut [Tri],
    host: &[Tri],
) -> usize {
    promote_inner(cutter, host, KEEP_INCIDENCE, FINITE_INCIDENCE, &Default::default())
}

/// The plain corner rules, for every corner that is not `protected`.
pub(super) fn promote_except(
    cutter: &mut [Tri], host: &[Tri], protected: &rustc_hash::FxHashSet<separate_incidence::Key>,
) -> usize {
    promote_inner(cutter, host, false, false, protected)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn promote_inner(
    cutter: &mut [Tri],
    host: &[Tri],
    keep_incidence: bool,
    finite_incidence: bool,
    protected: &rustc_hash::FxHashSet<separate_incidence::Key>,
) -> usize {
    if cutter.is_empty() || host.is_empty() { return 0; }
    let (mut welded, mut band) = (0usize, NearBand::default());
    [cutter as &[Tri], host].into_iter().for_each(|t| band.observe_tris(t));
    let host_verts = crate::kernel::near_band::exact_vertex_set(host); // #3353 N-ary half
    let faces: Vec<Face> = host.iter().filter_map(|&t| Face::new(t, &band)).collect();
    let mut guard = separate_incidence::Guard::new(&faces, host);
    let mut axis_planes: Option<Vec<AxisPlane>> = None;
    let mut selected_cache: rustc_hash::FxHashMap<[u64; 3], Selected> = Default::default();
    let mut contacts = 0usize;
    let mut proposals = Vec::new();
    for (ti, t) in cutter.iter().enumerate() {
        for (vi, v) in t.iter().enumerate() {
            if !protected.is_empty() && protected.contains(&separate_incidence::key(v)) { continue; }
            let vbits = crate::kernel::near_band::vertex_bits(v);
            if host_verts.contains(&vbits) { continue; } // #3353
            // Begin with the nearest noisy plane; covering-face preference revises an admitted lift.
            let best = selected_cache.entry(vbits).or_insert_with(|| {
                let mut on = Vec::new();
                let best = selection::select_noting_contacts(
                    *v, &faces, &band, &host_verts, keep_incidence.then_some(&mut on),
                );
                let keep = keep_incidence && best.is_some() && contacts + on.len() <= MAX_CONTACTS;
                if keep { contacts += on.len(); }
                Selected { best, on: keep.then_some(on), answer: None }
            }).best;
            // EXACT-PLANE LIFT (the crack-family fix): re-express the foot of
            // the perpendicular in the host triangle's EDGE BASIS and recombine
            // it with EXACT f64 arithmetic, so the welded vertex lies EXACTLY on
            // the host face's plane (orient3d == Zero) and the exact coplanar
            // carve fires — A/B seam vertices then intern to identical Vids.
            // The previous per-axis `snap()` of the foot re-scattered it 3–13 µm
            // OFF a tilted plane (per-axis snapping cannot hold a tilt), so the
            // tri-pair classified Segment/near-coplanar and the carve chords of
            // the two operands diverged by mm in-plane ⇒ exact-coordinate
            // boundary cracks on far-from-origin walls. On a weld failure
            // (degenerate basis / out-of-range / inexact recombination) the
            // vertex is left UNTOUCHED — never an inexact foot, which would be
            // off every grid and force the BigRational tier on every predicate
            // that sees it.
            if let Some((d, f)) = best {
                if let Some(q20) = exact_on_plane_weld(*v, f.t) {
                    let original = *v;
                    // #7292: Q20 and the initial axis foot use this drift admission.
                    let admits = |w| f.admits(original, w, d, &band, &host_verts);
                    // Begin with the admitted Q20 target in its selected basis.
                    // A late correction may preserve healthy source axis features;
                    // exact corner targets keep their original identity. Only a
                    // refused lift may try the exact axis foot; all Q20 gates above
                    // remain mandatory. Further independent axis feet use
                    // their own original normal bands, preserving prior axes.
                    let q20_admitted = admits(q20);
                    let mut initial_rescue_foot = None;
                    let target = if q20_admitted {
                        Some(q20)
                    } else {
                        exact_axis_plane_foot(original, f.t).filter(|&foot| admits(foot)).map(|foot| {
                            initial_rescue_foot = Some(foot);
                            let planes = axis_planes.get_or_insert_with(|| faces.iter()
                                .filter_map(|face| AxisPlane::new(face.t, face.band2)).collect());
                            complete_axis_rescue(foot, planes, &host_verts)
                        })
                    };
                    if let Some(w) = target {
                        // Numeric equality hides signed-zero writes performed
                        // by the original loop; corner identity uses raw bits.
                        if crate::kernel::near_band::vertex_bits(&w) != crate::kernel::near_band::vertex_bits(&original) {
                            proposals.push(transversal::Proposal { ti, vi, original, target: Some(w),
                                admitted_q20_face: q20_admitted.then_some((d, f)),
                                refused_face: (!q20_admitted).then_some(f), initial_foot: initial_rescue_foot });
                        }
                    }
                }
            }
        }
    }
    // Defer writes so the incidence map sees every ORIGINAL source triangle.
    // Calls with no proposed movement avoid the extra broadphase entirely.
    if !proposals.is_empty() {
        let incidences = incidence::ExactFaceIncidences::new(cutter, host);
        let source_axes = source_axes::SourceAxes::new(cutter);
        for proposal in &mut proposals {
            let Some(primary) = proposal.target else { continue; };
            let (original, admitted_q20_face) = (proposal.original, proposal.admitted_q20_face);
            // Build the guarded correction before rejecting its uncorrected
            // primary's incidental scatter. An established incidence-foot
            // fallback still takes priority when the primary loses incidence.
            let correction = admitted_q20_face.and_then(|(d, face)| {
                source_axes.candidate(original, primary, face.t, &host_verts)
                    .filter(|&candidate| {
                        face.admits(original, candidate, d, &band, &host_verts)
                            && incidences.admits(original, candidate, host)
                            && source_axes::retains_finite_contacts(primary, candidate, host)
                    })
            });
            let target = if incidences.admits(original, primary, host) {
                Some(correction.unwrap_or(primary))
            } else {
                // An admitted Q20 lift can scatter a tangential coordinate off
                // an existing exact shared face (#7292). Only then try the
                // selected axis plane's exact foot, under the same drift gate
                // and every original overlapping-face incidence. Keep the
                // established refused-Q20 axis-completion path unchanged.
                admitted_q20_face.and_then(|(d, face)| {
                    exact_axis_plane_foot(original, face.t).filter(|&foot| {
                        face.admits(original, foot, d, &band, &host_verts)
                            && incidences.admits(original, foot, host)
                    })
                }).or_else(|| correction.filter(|&candidate| {
                    // This NEW target replaces no previously valid resolution.
                    // Its exact selected-plane identity is already established
                    // by SourceAxes; require a finite host patch on that plane.
                    admitted_q20_face.is_some_and(|(_, face)| {
                        selection::projected_support_on_nondegenerate_plane(candidate, &face.t, &faces)
                            && source_axes::retains_finite_contacts(original, candidate, host)
                    })
                }))
            };
            proposal.target = target;
        }
        // Every certificate sees immutable ORIGINAL source facets. Rejected raw
        // keys retain their exact original bits; no alternate lift is attempted.
        if keep_incidence && proposals.iter().any(|proposal| proposal.target.is_some())
            && drop_refused(cutter, &mut proposals, &mut selected_cache, &mut guard, finite_incidence).is_err()
        {
            return welded; // caller rejects the whole Boolean on budget exhaustion
        }
        let rejected = transversal::rejected_keys(cutter, &proposals, &band);
        for proposal in proposals {
            let transversal::Proposal { ti, vi, original, target, .. } = proposal;
            if rejected.contains(&crate::kernel::near_band::vertex_bits(&original)) { continue; }
            if let Some(target) = target {
                cutter[ti][vi] = target;
                welded += usize::from(target != original);
            }
        }
    }
    diag::record(diag::ALL, welded);
    welded
}

/// Clear the target of every proposal the separate-surface guard refuses.
fn drop_refused(
    cutter: &[Tri], proposals: &mut [transversal::Proposal],
    selected: &mut rustc_hash::FxHashMap<[u64; 3], Selected>, guard: &mut separate_incidence::Guard,
    finite_incidence: bool,
) -> Result<(), crate::kernel::budget::incidence_work::Exhausted> {
    // No finite index or budget charge until an actual movement
    // survives the established admission rules.
    let cutter_edges = if finite_incidence { Some(super::finite::CutterEdges::new(cutter)?) } else { None };
    // The triangles that meet at a corner each propose the same move. The
    // guard's answer depends on nothing else, so it is asked once (#15111: a
    // large slab ran out of its allowance on repeats).
    for proposal in proposals {
        let Some(target) = proposal.target else { continue; };
        let corner = selected.get_mut(&crate::kernel::near_band::vertex_bits(&proposal.original))
            .expect("every weld proposal starts from a searched corner");
        let to = crate::kernel::near_band::vertex_bits(&target);
        let keeps = match corner.answer {
            Some((asked, keeps)) if asked == to => keeps,
            _ => {
                let face = proposal.admitted_q20_face.map(|(_, f)| f).or(proposal.refused_face)
                    .expect("every weld proposal retains its selected host face");
                guard.retains(proposal.original, target, face, corner.on.as_deref(), cutter_edges.as_ref())?
            }
        };
        corner.answer = Some((to, keeps));
        if !keeps { proposal.target = None; }
    }
    Ok(())
}
