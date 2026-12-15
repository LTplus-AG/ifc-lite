// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Group meshes by representation identity in first-seen order. The
//! occurrence verifier checks each candidate against its template (#3666).
//! This pass decides which rejected members still need the template.

mod occurrences;

use super::collate::{
    mat4_to_row_major_f32, Collated, InstanceMeshRef, InstanceOccurrence, InstanceTemplate,
};
use occurrences::Frame;
use nalgebra::Matrix4;
use rustc_hash::FxHashMap;

/// Group instanceable meshes by representation identity into templates +
/// per-instance transforms. `min_group` is the smallest occurrence count worth
/// instancing (groups below it are emitted flat); use 2 to instance any repeat.
///
/// `rtc` is the model RTC offset (`InstanceMeta.transform` is documented pre-RTC
/// at georeferenced magnitude, while each mesh's baked `origin` is post-RTC and
/// small). The per-occurrence relative transform is computed in the post-RTC
/// frame: on raw absolute placements `rel = m_k · m_ref⁻¹` lets a *rotated*
/// occurrence's translation reach `T_k − R_rel·T_ref ≈ 2× rtc` (the two ~1e6 m
/// terms add instead of cancel), which then places the occurrence at twice the
/// georeference and collapses f32 GLB exports. Reducing both transforms by `rtc`
/// first keeps `rel.translation` at building scale and consistent with the small
/// template origin.
///
/// `InstanceMeta.transform` (hence `rel`) is native-frame (IFC Z-up); positions
/// must share that frame — see [`collate_refs_in_basis`] otherwise.
pub fn collate_refs(meshes: &[InstanceMeshRef], min_group: usize, rtc: [f64; 3]) -> Collated {
    collate_refs_in_basis(meshes, min_group, rtc, None)
}

/// Compatibility entry point preserving the original verify-only emission
/// contract. Use [`collate_refs_in_basis`] for baked-frame output.
pub fn collate_refs_verified_in(
    meshes: &[InstanceMeshRef],
    min_group: usize,
    rtc: [f64; 3],
    verify_basis: Option<&Matrix4<f64>>,
) -> Collated {
    collate_refs_impl(meshes, min_group, rtc, verify_basis, false)
}

/// [`collate_refs`] against baked positions that are NOT in the native frame:
/// `baked_basis` is what the baker did to the vertices after `InstanceMeta` was
/// captured, so that `p_baked = B · p_native`.
///
/// `B` is applied to BOTH halves of this function's output, not only to the
/// #3666 reconstruction check:
///
/// * the check compares `B · rel · B⁻¹` against the baked vertices (as it
///   always did — see [`super::verify`]'s module doc), and
/// * every emitted [`InstanceOccurrence::transform`] is that same conjugated
///   `B · rel · B⁻¹`, so a consumer that uses the emitted `rel` directly places
///   the occurrence in the frame its vertices are in.
///
/// This is the `#4118` behaviour change, exposed under a new name because
/// `collate_refs_verified_in` promised that its basis touched only the check;
/// that compatibility entry point retains its original output. `rtc` is the same kind of
/// argument — `to_post_rtc` already applies it to output and check alike — and
/// the site rotation simply had no slot until now.
///
/// Pass `None` (via [`collate_refs`]) when the baked positions ARE native; the
/// multiplication is then not performed at all, so the bytes are unchanged.
pub fn collate_refs_in_basis(
    meshes: &[InstanceMeshRef],
    min_group: usize,
    rtc: [f64; 3],
    baked_basis: Option<&Matrix4<f64>>,
) -> Collated {
    collate_refs_impl(meshes, min_group, rtc, baked_basis, true)
}

fn collate_refs_impl(
    meshes: &[InstanceMeshRef],
    min_group: usize,
    rtc: [f64; 3],
    baked_basis: Option<&Matrix4<f64>>,
    emit_in_basis: bool,
) -> Collated {
    let Some(frame) = Frame::new(rtc, baked_basis, emit_in_basis) else {
        crate::diag::diag_warn!(
            { "instancing: baked_basis is singular; refusing the whole collation (nothing instanced, every drawable mesh still drawn flat)" }
            else {
                #[cfg(any(debug_assertions, test))]
                eprintln!(
                    "[instancing] baked_basis is singular; refusing the whole \
                     collation (nothing instanced, every drawable mesh drawn flat)"
                );
            }
        );
        return all_drawable_flat(meshes);
    };
    // First-seen order keeps output deterministic regardless of hash iteration.
    let mut order: Vec<u128> = Vec::new();
    let mut groups: FxHashMap<u128, Vec<usize>> = FxHashMap::default();
    // Non-instanceable meshes (void-cut walls, multi-item merges, site-rotated
    // elements — anything carrying no usable InstanceMeta) still must be DRAWN, so
    // they're routed to flat_indices and emitted as flat singleton templates.
    // Dropping them here would silently lose geometry now that capture is always-on
    // and real models feed the collator — the unit fixtures were all instanceable,
    // which hid this. A non-empty non-instanceable mesh goes flat; an EMPTY mesh
    // carries nothing to draw UNLESS it is a #1623 Phase 3 don't-bake occurrence
    // placeholder (empty geometry + instanceable InstanceMeta) — the shared template
    // supplies its geometry, so it joins its rep group like a materialized member.
    let mut flat: Vec<usize> = Vec::new();
    for (i, m) in meshes.iter().enumerate() {
        match m.instance_meta {
            Some(im) if im.instanceable => {
                groups
                    .entry(im.rep_identity)
                    .or_insert_with(|| {
                        order.push(im.rep_identity);
                        Vec::new()
                    })
                    .push(i);
            }
            // Empty + non-instanceable = nothing to draw (skip); non-empty +
            // non-instanceable = flat singleton.
            _ if !m.positions.is_empty() => flat.push(i),
            _ => {}
        }
    }

    let mut out = Collated {
        flat_indices: flat,
        ..Collated::default()
    };
    for rep in order {
        let members = &groups[&rep];
        // Template = the first NON-EMPTY (materialized) member. Empty members are
        // don't-bake placeholders whose geometry IS this template.
        let Some(t_idx) = members
            .iter()
            .copied()
            .find(|&i| !meshes[i].positions.is_empty())
        else {
            // All-empty group: no template geometry to draw against. Unreachable by
            // the caller contract (a materialized template always accompanies its
            // occurrences); there is nothing to emit, so report the loss instead of
            // emitting empty singletons that draw nothing.
            out.dropped_placeholders += members.len();
            continue;
        };
        let template = &meshes[t_idx];
        // `Frame::placement` composes in the post-RTC frame so the georeferenced
        // offset cancels exactly regardless of each occurrence's rotation.
        let m_ref = frame.placement(template);
        // Computed BEFORE the threshold check: every refusal below needs it to
        // place the group's pose-only placeholders (see `fall_back`).
        let m_ref_inv = m_ref.try_inverse();

        // The template is the geometry EVERY occurrence in this group will be
        // drawn with, and it is the one member nothing checks: it pairs with
        // itself trivially (the template short-circuit in `Frame::verified_occurrences`), while
        // pose-only and rigid members are exempt by design. So a group of a
        // non-finite template plus placeholders had no member the reconstruction
        // check ever looked at, and substituted the NaN geometry once per
        // occurrence. Check it once, here, and refuse the group — with `None`,
        // because placing anything against untrustworthy geometry is the thing
        // being prevented.
        if !template.positions.iter().all(|p| p.is_finite()) {
            // The check cannot move below the threshold: a below-threshold group
            // with pose-only members is still instanced (that is what
            // `fall_back` does with a valid `m_ref_inv`), so deferring it would
            // put the NaN template back into exactly those occurrences. What the
            // threshold DOES decide is whether the refusal changed anything —
            // a group that was going flat regardless was never refused a
            // template, so counting it would inflate the figure.
            if members.len() >= min_group.max(1)
                || members.iter().any(|&i| meshes[i].positions.is_empty())
            {
                out.verification_rejections += 1;
            }
            fall_back(&mut out, meshes, rep, members, t_idx, None, &frame);
            continue;
        }
        if members.len() < min_group.max(1) {
            fall_back(&mut out, meshes, rep, members, t_idx, m_ref_inv.as_ref(), &frame);
            continue;
        }
        let Some(m_ref_inv) = m_ref_inv else {
            // A singular template placement is the one refusal that genuinely
            // cannot place a placeholder: there is no `rel` to compute for
            // anyone. `fall_back` counts what it has to drop.
            fall_back(&mut out, meshes, rep, members, t_idx, None, &frame);
            continue;
        };

        if let Some(occurrences) =
            frame.verified_occurrences(meshes, members, t_idx, m_ref, m_ref_inv)
        {
            out.templates.push(InstanceTemplate {
                rep_identity: rep,
                template_index: t_idx,
                occurrences,
            });
            continue;
        }

        out.verification_rejections += 1;
        fall_back(&mut out, meshes, rep, members, t_idx, Some(&m_ref_inv), &frame);
    }
    out
}

/// What a group that will NOT be instanced as a whole leaves behind.
///
/// Every materialized member draws itself, flat. But a #1623 Phase 3 don't-bake
/// placeholder (empty geometry, placement only) has nothing of its own to draw:
/// the template IS its geometry. Routing the whole group flat dropped those
/// placeholders entirely — neither instanced nor drawn, the occurrence gone from
/// the output with nothing reporting it.
///
/// A placeholder is also never the member that failed: with no baked vertices it
/// can never be verified in either direction, and the template is the only
/// geometry it could ever be drawn with (before the #3666 check existed, that is
/// exactly what it got). So when `place_with` (the template's inverse placement)
/// exists, the template and its placeholders stay instanced and only the
/// stand-alone members are flattened. When it does not, nothing can be placed,
/// and the placeholders are counted rather than quietly discarded.
fn fall_back(
    out: &mut Collated,
    meshes: &[InstanceMeshRef],
    rep: u128,
    members: &[usize],
    t_idx: usize,
    place_with: Option<&Matrix4<f64>>,
    frame: &Frame,
) {
    let pose_only: Vec<usize> = members
        .iter()
        .copied()
        .filter(|&i| meshes[i].positions.is_empty())
        .collect();
    let materialized = || members.iter().copied().filter(|&i| !meshes[i].positions.is_empty());
    let Some(m_ref_inv) = place_with.filter(|_| !pose_only.is_empty()) else {
        out.dropped_placeholders += pose_only.len();
        out.flat_indices.extend(materialized());
        return;
    };
    // The template rides along as its own occurrence (identity `rel`, exactly as
    // on the success path) rather than going flat, so its geometry is uploaded
    // once and drawn once.
    let kept: Vec<InstanceOccurrence> = std::iter::once(t_idx)
        .chain(pose_only)
        .map(|i| {
            let rel = frame.placement(&meshes[i]) * m_ref_inv;
            let rel = frame.emit(rel);
            InstanceOccurrence {
                mesh_index: i,
                transform: mat4_to_row_major_f32(&rel),
            }
        })
        .collect();
    out.templates.push(InstanceTemplate {
        rep_identity: rep,
        template_index: t_idx,
        occurrences: kept,
    });
    out.flat_indices.extend(materialized().filter(|&i| i != t_idx));
}

/// Every mesh that carries geometry, rendered flat: the whole-input fallback when
/// collation is refused before any group is examined. Empty (pose-only) members
/// cannot go flat — they have nothing to draw on their own and exist only as
/// occurrences of a template, and this result has none — so they are counted in
/// `dropped_placeholders` exactly as `fall_back` counts the ones it cannot place.
/// Reporting the loss is the whole point of that field: an occurrence going
/// missing must not look like an occurrence that was never fed in.
fn all_drawable_flat(meshes: &[InstanceMeshRef]) -> Collated {
    Collated {
        flat_indices: (0..meshes.len())
            .filter(|&i| !meshes[i].positions.is_empty())
            .collect(),
        // A placeholder is an EMPTY mesh with instanceable meta; an empty mesh
        // without it carries nothing and was never an occurrence, so it is not a
        // loss to report (the grouping loop skips it the same way).
        dropped_placeholders: meshes
            .iter()
            .filter(|m| {
                m.positions.is_empty() && m.instance_meta.is_some_and(|im| im.instanceable)
            })
            .count(),
        ..Collated::default()
    }
}
