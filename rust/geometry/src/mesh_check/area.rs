// SPDX-License-Identifier: MPL-2.0
use crate::math::v3::{norm, tri_normal, V3};
use crate::mesh::Mesh;

/// Triangle `t`'s corners widened to f64, or `None` when one names a vertex
/// the mesh does not have. The one corner read of [`surface_area`] and
/// `shape::triangle_shape`.
pub(super) fn corners(mesh: &Mesh, t: &[u32; 3]) -> Option<[V3; 3]> {
    Some(stored_corners(mesh, t)?.map(widen))
}

#[inline]
pub(super) fn widen(p: [f32; 3]) -> V3 {
    [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]
}

#[inline]
pub(super) fn stored_corners(mesh: &Mesh, t: &[u32; 3]) -> Option<[[f32; 3]; 3]> {
    let point = |i: u32| -> Option<[f32; 3]> {
        let start = (i as usize).checked_mul(3)?;
        mesh.positions.get(start..start.checked_add(3)?)?.try_into().ok()
    };
    Some([point(t[0])?, point(t[1])?, point(t[2])?])
}

/// Total triangle area in the mesh's local frame. Invalid geometry has no
/// measurement: an index past the positions, a non-finite sum, or an index
/// buffer that is not whole triangles (its trailing indices are unchecked).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn surface_area(mesh: &Mesh) -> Option<f64> {
    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    if !rest.is_empty() {
        return None;
    }
    let area = triangles.iter().try_fold(0.0, |area, t| {
        let [a, b, c] = corners(mesh, t)?;
        Some(area + 0.5 * norm(tri_normal(a, b, c)))
    })?;
    area.is_finite().then_some(area)
}

/// Measures and the exact-edge imbalance screen in one pass. The latter
/// shares the #15128 post-cut screen and costs no further triangle walk.
/// Area and unsigned volume use the same order as the individual queries.
pub(crate) struct CutMeasures {
    pub(crate) area: f64,
    pub(crate) volume: f64,
    pub(crate) unbalanced: bool,
    pub(crate) mixed_signs: bool,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn cut_measures(mesh: &Mesh, reference: &[f64; 3]) -> Option<CutMeasures> {
    use crate::kernel::signed_volume::tetra_volume6;

    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    if !rest.is_empty() {
        return None;
    }
    let mut area = 0.0;
    let mut six = 0.0;
    let mut balance = 0_u64;
    let (mut pos_tet, mut neg_tet) = (false, false);
    for t in triangles {
        let [pa, pb, pc] = stored_corners(mesh, t)?;
        balance = balance.wrapping_add(triangle_balance(pa, pb, pc));
        let [a, b, c] = [pa, pb, pc].map(widen);
        area += 0.5 * norm(tri_normal(a, b, c));
        let tet = tetra_volume6(&a, &b, &c, reference);
        pos_tet |= tet > 0.0;
        neg_tet |= tet < 0.0;
        six += tet;
    }
    (area.is_finite() && six.is_finite()).then_some(CutMeasures {
        area,
        volume: six.abs() / 6.0,
        unbalanced: balance != 0,
        mixed_signs: pos_tet && neg_tet,
    })
}

/// Opposite directed edges cancel mod 2^64. A nonzero sum proves an
/// unmatched exact edge. Zero is a fast screen, not a topology certificate.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn triangle_balance(pa: [f32; 3], pb: [f32; 3], pc: [f32; 3]) -> u64 {
    let ha = vertex_tag(pa);
    let hb = vertex_tag(pb);
    let hc = vertex_tag(pc);
    ha.rotate_left(17)
        .wrapping_mul(hb)
        .wrapping_sub(hb.rotate_left(17).wrapping_mul(ha))
        .wrapping_add(hb.rotate_left(17).wrapping_mul(hc))
        .wrapping_sub(hc.rotate_left(17).wrapping_mul(hb))
        .wrapping_add(hc.rotate_left(17).wrapping_mul(ha))
        .wrapping_sub(ha.rotate_left(17).wrapping_mul(hc))
}

#[inline]
fn vertex_tag(p: [f32; 3]) -> u64 {
    let x = u64::from((p[0] + 0.0_f32).to_bits());
    let y = u64::from((p[1] + 0.0_f32).to_bits());
    let z = u64::from((p[2] + 0.0_f32).to_bits());
    let h = x.wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ y.wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ z.wrapping_mul(0x94d0_49bb_1331_11eb);
    h ^ (h >> 31)
}
