// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #1623 Phase 2 don't-bake finalize helpers (`collate.rs` split) plus
//! `bake_template_at_world` for mirroring/far-anchor templates (#14582).

use super::collate::{compose_world, mat4_to_row_major_f32, to_post_rtc, InstanceMeshRef};
use super::compensated::{
    affine_linear_with_err, affine_origin_with_err, affine_source_origin, is_affine, vec3_norm,
};
use crate::mesh::{InstanceMeta, Mesh};
use nalgebra::{Matrix3, Matrix4};

/// Compose PRE-RTC world transform `transform·local·canonical` as row-major `[f64; 16]`.
pub fn compose_instance_world_row_major(meta: &InstanceMeta) -> [f64; 16] {
    let m = compose_world(meta);
    std::array::from_fn(|i| m[(i / 4, i % 4)])
}

/// Template-relative transform `rel = post_rtc(M_k) · post_rtc(M_ref)⁻¹` as
/// row-major `[f32; 16]`, or `None` when `M_ref` is singular or any narrowed
/// entry is non-finite (#1623 Phase 2).
pub fn instance_rel_row_major_f32(
    m_k: &[f64; 16],
    m_ref: &[f64; 16],
    rtc: [f64; 3],
) -> Option<[f32; 16]> {
    let narrowed = mat4_to_row_major_f32(&instance_rel(m_k, m_ref, rtc)?);
    narrowed.iter().all(|v| v.is_finite()).then_some(narrowed)
}

/// True iff `rel`'s 3×3 linear block is an exact signed permutation (`0`/`±1`).
pub(super) fn is_exact_signed_permutation(rel: &Matrix4<f64>) -> bool {
    let mut used_col = [false; 3];
    for r in 0..3 {
        let mut found = false;
        for (c, used) in used_col.iter_mut().enumerate() {
            let v = rel[(r, c)];
            if v == 0.0 {
                continue;
            }
            if (v == 1.0 || v == -1.0) && !found && !*used {
                *used = true;
                found = true;
            } else {
                return false;
            }
        }
        if !found {
            return false;
        }
    }
    true
}

/// Per-axis conservative upper bound (metres) on the extra vertex error
/// introduced by mapping a template (with own f32 local reach `local_reach` and
/// already-accumulated `inherited_error`) through `rel`'s linear block. With
/// `preserve_native`, for an exact signed permutation, the f32 values survive.
pub(super) fn quant_amplification_vec(
    rel: &Matrix4<f64>,
    preserve_native: bool,
    local_reach: [f64; 3],
    inherited_error: [f64; 3],
) -> [f64; 3] {
    let half_eps = 0.5 * f64::from(f32::EPSILON);
    std::array::from_fn(|r| {
        (0..3)
            .map(|c| {
                let l_abs = rel[(r, c)].abs();
                let native = if preserve_native {
                    0.0
                } else {
                    half_eps * local_reach[c]
                };
                l_abs * (native + inherited_error[c])
            })
            .sum()
    })
}

/// [`instance_rel_row_major_f32`] before f32 narrowing. Plain `f64` on purpose:
/// the browser batch calls this per copy and must not pull the exact-rational
/// path into the core bundle. The extras bundle has that path: `diagnoseGeometry`
/// runs `process_geometry`, which links the native finalize (#14582).
fn instance_rel(m_k: &[f64; 16], m_ref: &[f64; 16], rtc: [f64; 3]) -> Option<Matrix4<f64>> {
    let mk = to_post_rtc(Matrix4::from_row_slice(m_k), rtc);
    let mref_inv = to_post_rtc(Matrix4::from_row_slice(m_ref), rtc).try_inverse()?;
    Some(mk * mref_inv)
}

/// Bake a SOURCE-coords `Mesh` at a PRE-RTC row-major world transform into absolute
/// POST-RTC world geometry `(positions, normals, indices)` (#1623 Phase 2 orphan
/// fallback; positions include `source.origin`, normals use inverse-transpose,
/// mirrors rewind indices).
pub fn bake_source_at_world(source: &Mesh, world_row_major: &[f64; 16], rtc: [f64; 3]) -> BakedMesh {
    let m = to_post_rtc(Matrix4::from_row_slice(world_row_major), rtc);
    bake(&source.positions, &source.normals, &source.indices, source.origin, &m, [0.0; 3])
}

/// `(positions, normals, indices)` of a baked mesh.
type BakedMesh = (Vec<f32>, Vec<f32>, Vec<u32>);

/// True when a baked mesh is non-empty and every narrowed f32 position and
/// normal is finite (guards against finite f64 inputs overflowing f32).
fn baked_is_finite((positions, normals, indices): &BakedMesh) -> bool {
    !positions.is_empty()
        && !indices.is_empty()
        && positions.iter().all(|v| v.is_finite())
        && normals.iter().all(|v| v.is_finite())
}

/// Bake a SOURCE-coords `Mesh` at a PRE-RTC row-major world transform relative
/// to the transformed f64 `origin`, returning `(baked, origin, origin_err)` (#14582).
/// Returns `None` if placement, origin, or narrowed f32 buffers are non-finite or empty.
pub fn bake_source_with_origin(
    source: &Mesh,
    world_row_major: &[f64; 16],
    rtc: [f64; 3],
) -> Option<(BakedMesh, [f64; 3], [f64; 3])> {
    let m_pre = Matrix4::from_row_slice(world_row_major);
    if !m_pre.iter().all(|v| v.is_finite()) || !rtc.iter().all(|v| v.is_finite()) {
        return None;
    }
    let (origin, origin_err, bake_m): ([f64; 3], [f64; 3], Matrix4<f64>) = if is_affine(&m_pre) {
        let (origin, origin_err) =
            affine_source_origin(source.origin, world_row_major, &m_pre, rtc)?;
        (origin, origin_err, m_pre)
    } else {
        let m = to_post_rtc(m_pre, rtc);
        if !m.iter().all(|v| v.is_finite()) {
            return None;
        }
        // Non-affine (projective) division has uncertified origin error: return
        // `+∞` so callers bake cleanly without promoting it as a certified anchor.
        (
            m.transform_point(&nalgebra::Point3::from(source.origin)).into(),
            [f64::INFINITY; 3],
            m,
        )
    };
    if !origin.iter().all(|v| v.is_finite()) {
        return None;
    }
    let baked = bake_relative(&source.positions, &source.normals, &source.indices, source.origin, &bake_m, origin);
    baked_is_finite(&baked).then_some((baked, origin, origin_err))
}

/// Copy a finished template mesh to `world_row_major` (PRE-RTC), returning
/// `(baked, origin, inherited_error)` or `None` when singular, non-finite,
/// non-affine under a finite cap, or extra error exceeds `max_quant_error_m` (#14582).
pub fn bake_template_at_world(
    template: &InstanceMeshRef,
    world_row_major: &[f64; 16],
    rtc: [f64; 3],
    max_quant_error_m: f64,
) -> Option<(BakedMesh, [f64; 3], [f64; 3])> {
    let template_world = compose_instance_world_row_major(template.instance_meta?);
    let mk_pre = Matrix4::from_row_slice(world_row_major);
    let mref_pre = Matrix4::from_row_slice(&template_world);
    let both_affine = is_affine(&mk_pre) && is_affine(&mref_pre);
    if !both_affine && max_quant_error_m != f64::INFINITY {
        return None;
    }
    // When both transforms are affine, `bake_relative` uses only the 3×3 linear
    // block and `origin`, so compute `L_rel` directly (avoiding unused `t_rel`
    // overflow on `~1e308` translations and capturing `l_rel_err`) (#14582).
    let (rel, l_rel_err) = if both_affine {
        let (l_rel, l_rel_err) =
            affine_linear_with_err(world_row_major, &template_world, &mk_pre, &mref_pre)?;
        let mut rel = Matrix4::identity();
        rel.fixed_view_mut::<3, 3>(0, 0).copy_from(&l_rel);
        (rel, l_rel_err)
    } else {
        (instance_rel(world_row_major, &template_world, rtc)?, Matrix3::zeros())
    };
    if !rel.iter().all(|v| v.is_finite()) || crate::math::normals::normal_matrix(&rel).is_none() {
        return None;
    }
    let mut local_reach = [0.0f64; 3];
    for p in template.positions.chunks_exact(3) {
        for k in 0..3 {
            let v = f64::from(p[k]);
            if !v.is_finite() {
                return None;
            }
            local_reach[k] = local_reach[k].max(v.abs());
        }
    }
    // Rebase `template.origin` in source coordinates via exact rational solve
    // before applying `L_k` and `T_k - rtc` (#14582).
    let (origin, origin_err) = if both_affine {
        affine_origin_with_err(template.origin, world_row_major, &template_world, &mk_pre, &mref_pre, rtc)?
    } else {
        let origin: [f64; 3] = rel.transform_point(&nalgebra::Point3::from(template.origin)).into();
        (origin, [f64::INFINITY; 3])
    };
    if !origin.iter().all(|v| v.is_finite()) {
        return None;
    }
    let inherited_error = if both_affine {
        if !origin_err.iter().all(|v| v.is_finite()) {
            return None;
        }
        let quant = quant_amplification_vec(&rel, is_exact_signed_permutation(&rel), local_reach, [0.0; 3]);
        let err = std::array::from_fn(|r| {
            let lin_err: f64 = (0..3).map(|c| l_rel_err[(r, c)] * local_reach[c]).sum();
            quant[r] + origin_err[r] + lin_err
        });
        if !err.iter().all(|v| v.is_finite()) {
            return None;
        }
        if max_quant_error_m != f64::INFINITY {
            let amp = vec3_norm(err);
            if !amp.is_finite() || !(amp <= max_quant_error_m) {
                return None;
            }
        }
        err
    } else {
        [f64::INFINITY; 3]
    };
    let baked = bake_relative(template.positions, template.normals, template.indices, template.origin, &rel, origin);
    baked_is_finite(&baked).then_some((baked, origin, inherited_error))
}

/// Move a mesh by `m`, storing positions relative to `baked_origin = m * origin`.
/// When `m` is affine, applies its 3×3 linear block directly to local offsets so
/// large translations (e.g. `2^54`) cannot cancel small local coordinates (#14582).
fn bake_relative(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    origin: [f64; 3],
    m: &Matrix4<f64>,
    baked_origin: [f64; 3],
) -> BakedMesh {
    if !is_affine(m) {
        return bake(positions, normals, indices, origin, m, baked_origin);
    }
    let linear = m.fixed_view::<3, 3>(0, 0);
    let vcount = positions.len() / 3;
    let mut out = Vec::with_capacity(positions.len());
    for v in 0..vcount {
        let p = linear
            * nalgebra::Vector3::new(
                f64::from(positions[v * 3]),
                f64::from(positions[v * 3 + 1]),
                f64::from(positions[v * 3 + 2]),
            );
        out.push(p.x as f32);
        out.push(p.y as f32);
        out.push(p.z as f32);
    }
    finish_bake(out, normals, indices, m)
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
    finish_bake(positions, normals, indices, m)
}

fn finish_bake(
    positions: Vec<f32>,
    normals: &[f32],
    indices: &[u32],
    m: &Matrix4<f64>,
) -> BakedMesh {
    let mut normals = normals[..normals.len() / 3 * 3].to_vec();
    crate::math::normals::transform_normals_in_place(&mut normals, m);
    let mut indices = indices.to_vec();
    crate::math::winding::rewind_if_mirrored(&mut indices, m);
    (positions, normals, indices)
}
