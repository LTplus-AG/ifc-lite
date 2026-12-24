// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #1623 Phase 2 don't-bake finalize helpers.
//!
//! Split out of `collate.rs` to keep that module under its size ratchet; the
//! logic is unchanged, so instanced-occurrence placement (and every
//! reconstructed byte) is identical. These three functions let the browser
//! don't-bake path record and, if needed, recover a world placement WITHOUT
//! ever materializing the occurrence's own baked vertices — see each fn doc.
//! `bake_template_at_world` moves a finished template instead (#14582).

use super::collate::{compose_world, mat4_to_row_major_f32, to_post_rtc, InstanceMeshRef};
use crate::mesh::{InstanceMeta, Mesh};
use nalgebra::Matrix4;

/// Compose an occurrence's full PRE-RTC world transform `transform·local·canonical`
/// as a row-major `[f64; 16]`. Public so the processing crate's don't-bake finalize
/// (#1623 Phase 2) can record the SAME world placement `collate_refs` computes for a
/// baked occurrence — without materializing the occurrence's vertices.
pub fn compose_instance_world_row_major(meta: &InstanceMeta) -> [f64; 16] {
    let m = compose_world(meta);
    let mut out = [0.0f64; 16];
    for r in 0..4 {
        for c in 0..4 {
            out[r * 4 + c] = m[(r, c)];
        }
    }
    out
}

/// Template-relative instance transform `rel = post_rtc(M_k) · post_rtc(M_ref)⁻¹`
/// as a row-major `[f32; 16]`, or `None` when `M_ref` is singular. `m_k` / `m_ref`
/// are PRE-RTC row-major world transforms (see [`compose_instance_world_row_major`]);
/// `rtc` is the model offset. This is EXACTLY `collate_refs`' per-occurrence `rel`,
/// exposed for the don't-bake finalize where the occurrence carries no geometry to
/// group — the template's baked world geometry placed by `rel` reproduces the
/// occurrence's world geometry (bounded by `verify_recomposition`). #1623 Phase 2.
pub fn instance_rel_row_major_f32(
    m_k: &[f64; 16],
    m_ref: &[f64; 16],
    rtc: [f64; 3],
) -> Option<[f32; 16]> {
    instance_rel(m_k, m_ref, rtc).map(|rel| mat4_to_row_major_f32(&rel))
}

/// [`instance_rel_row_major_f32`], and the furthest its narrowing to f32 moves a
/// template point whose coordinates are at most `reach` from zero. A template that
/// stands kilometres from its copy leaves a large translation, and f32 steps are
/// 8 mm wide at 100 km.
pub fn instance_rel_row_major_f32_within(
    m_k: &[f64; 16],
    m_ref: &[f64; 16],
    rtc: [f64; 3],
    reach: [f64; 3],
) -> Option<([f32; 16], f64)> {
    let rel = instance_rel(m_k, m_ref, rtc)?;
    let narrowed = mat4_to_row_major_f32(&rel);
    let reach = [reach[0], reach[1], reach[2], 1.0];
    let moved = |row: usize| -> f64 {
        (0..4)
            .map(|c| (rel[(row, c)] - f64::from(narrowed[row * 4 + c])).abs() * reach[c])
            .sum()
    };
    let moved = nalgebra::Vector3::new(moved(0), moved(1), moved(2)).norm();
    Some((narrowed, moved))
}

/// [`instance_rel_row_major_f32`] before its narrowing.
fn instance_rel(m_k: &[f64; 16], m_ref: &[f64; 16], rtc: [f64; 3]) -> Option<Matrix4<f64>> {
    let mk = to_post_rtc(Matrix4::from_row_slice(m_k), rtc);
    let mref = to_post_rtc(Matrix4::from_row_slice(m_ref), rtc);
    Some(mk * mref.try_inverse()?)
}

/// Bake a SOURCE-coords `Mesh` at a PRE-RTC row-major world transform into absolute
/// POST-RTC world geometry `(positions, normals, indices)` — the #1623 Phase 2
/// finalize fallback for a don't-bake instance whose template occurrence never
/// materialized (an orphan; effectively unreachable for the eligible single-solid
/// type-instanced set, but kept so geometry is NEVER silently lost). The affine part
/// transforms positions; the inverse-transpose of the linear part transforms normals
/// (renormalized); a mirroring transform also reverses the triangle order, as the
/// flat mapped path does. Geometrically equal to the baked flat occurrence (same triangles);
/// the registry source is pre-weld, so vertices are unwelded — that changes only the
/// vertex count, not the rendered surface. Source positions are relative to the
/// source's f64 `origin`, which a raw national-grid item keeps (#7690).
pub fn bake_source_at_world(
    source: &Mesh,
    world_row_major: &[f64; 16],
    rtc: [f64; 3],
) -> BakedMesh {
    let m = to_post_rtc(Matrix4::from_row_slice(world_row_major), rtc);
    bake(
        &source.positions,
        &source.normals,
        &source.indices,
        source.origin,
        &m,
        [0.0; 3],
    )
}

/// `(positions, normals, indices)` of a baked mesh.
type BakedMesh = (Vec<f32>, Vec<f32>, Vec<u32>);

/// A copy of `template`, a finished template mesh whose instance metadata places
/// it, moved to `world_row_major` (PRE-RTC). Built from that mesh rather than from
/// the raw source so it keeps the element pipeline's cleanup and orientation, which
/// a mirror carries over once the triangles are reversed with it (#14582). The
/// second value is the f64 origin the positions are relative to: the template's
/// own, moved along. Far from the model's origin an absolute f32 position would
/// lose millimetres. `None` when the template cannot be placed back.
pub fn bake_template_at_world(
    template: &InstanceMeshRef,
    world_row_major: &[f64; 16],
    rtc: [f64; 3],
) -> Option<(BakedMesh, [f64; 3])> {
    let template_world = compose_instance_world_row_major(template.instance_meta?);
    let rel = instance_rel(world_row_major, &template_world, rtc)?;
    let origin = rel
        .transform_point(&nalgebra::Point3::from(template.origin))
        .into();
    let baked = bake(
        template.positions,
        template.normals,
        template.indices,
        template.origin,
        &rel,
        origin,
    );
    Some((baked, origin))
}

/// Move a mesh by `m`: positions, normals and, under a mirror, triangle order.
/// The moved positions are narrowed relative to `baked_origin`.
fn bake(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    origin: [f64; 3],
    m: &Matrix4<f64>,
    baked_origin: [f64; 3],
) -> BakedMesh {
    let source = positions;
    let vcount = source.len() / 3;
    let mut positions = Vec::with_capacity(source.len());
    for v in 0..vcount {
        let p = m * nalgebra::Vector4::new(
            source[v * 3] as f64 + origin[0],
            source[v * 3 + 1] as f64 + origin[1],
            source[v * 3 + 2] as f64 + origin[2],
            1.0,
        );
        positions.push((p.x / p.w - baked_origin[0]) as f32);
        positions.push((p.y / p.w - baked_origin[1]) as f32);
        positions.push((p.z / p.w - baked_origin[2]) as f32);
    }
    let mut normals = normals[..normals.len() / 3 * 3].to_vec();
    crate::math::normals::transform_normals_in_place(&mut normals, m);
    let mut indices = indices.to_vec();
    crate::math::winding::rewind_if_mirrored(&mut indices, m);
    (positions, normals, indices)
}
