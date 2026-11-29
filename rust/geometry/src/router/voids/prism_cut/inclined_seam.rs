// SPDX-License-Identifier: MPL-2.0
//! Choose a stored fan centre on the material side of a rounded rim (#11604).
use crate::kernel::{
    mesh_bridge::{snap, SNAP_GRID},
    predicates::orient3d_explicit,
    Sign,
};
use crate::math::v3::{add, cross, dot, normalize, sub, tri_normal, V3};

/// The two f32 coordinates bracketing an ideal position, nearest first.
fn bracket(x: f64) -> [f32; 2] {
    let y = x as f32;
    [
        y,
        match f64::from(y).total_cmp(&x) {
            std::cmp::Ordering::Less => y.next_up(),
            std::cmp::Ordering::Greater => y.next_down(),
            std::cmp::Ordering::Equal => y,
        },
    ]
}

/// Round an ideal centre to the nearest corner of its f32 cell that is
/// behind both oriented child planes. The other material can occupy the
/// opposite side of either plane. Keep the first corner on a distance tie.
fn round_inward(ideal: V3, [a, b, q, c]: [V3; 4]) -> Option<[f32; 3]> {
    let [xs, ys, zs] = ideal.map(bracket);
    let mut best = None;
    let mut distance = f64::INFINITY;
    for x in xs {
        for y in ys {
            for z in zs {
                let p = [x, y, z].map(f64::from);
                let delta = sub(p, ideal);
                let d2 = dot(delta, delta);
                if d2 < distance
                    && orient3d_explicit(a, b, q, p) != Sign::Negative
                    && orient3d_explicit(a, q, c, p) != Sign::Negative
                {
                    best = Some([x, y, z]);
                    distance = d2;
                }
            }
        }
    }
    best
}

pub(super) fn center(rim @ [a, b, q, c]: [V3; 4]) -> Option<([f32; 3], [usize; 3])> {
    let normal = normalize(tri_normal(a, b, c), 0.0)?;
    // Limit the crease to the rounding envelope of this particular face,
    // capped at the kernel's reconciliation step even at large coordinates.
    let ulp = std::array::from_fn(|k| {
        let v = rim.iter().map(|p| p[k].abs() as f32).fold(0.0, f32::max);
        f64::from(v.next_up()) - f64::from(v)
    });
    let tolerance = dot(normal.map(f64::abs), ulp).min(SNAP_GRID);
    if dot(sub(q, a), normal).abs() > tolerance {
        return None;
    }

    // For a fixed rim, the signed volume between two fans is the centre
    // displacement dotted with the rim's vector area (up to a constant).
    // Prefer the least additional material removal on the kernel's grid.
    // Measuring about A avoids cancellation when the wall is translated.
    let [sa, sb, sq, sc] = rim.map(|p| p.map(snap));
    let area = cross(sub(sb, sc), sub(sq, sa));
    let mut best = None;
    let mut height = f64::NEG_INFINITY;
    for [i, j] in [[1, 3], [1, 2], [2, 3]] {
        let ideal = add(add(a, rim[i]), rim[j]).map(|x| x / 3.0);
        if let Some(p) = round_inward(ideal, rim) {
            let stored = p.map(f64::from);
            let score = dot(sub(stored.map(snap), sa), area);
            if score > height && dot(sub(stored, a), normal).abs() <= tolerance {
                best = Some((p, [0, i, j]));
                height = score;
            }
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rounded_centre_stays_on_material_side_of_both_facets_11604() {
        // Stored rim of the 0.17 degree wall with the recess turned +0.1 degrees.
        let a = [2.9994066_f32, 2.473999, 0.5].map(f64::from);
        let b = [4.999412_f32, 2.4799335, 2.5].map(f64::from);
        let q = [4.332734_f32, 2.477955, 2.5].map(f64::from);
        let c = [3.9994602_f32, 2.4769661, 2.5].map(f64::from);
        assert_ne!(orient3d_explicit(a, b, c, q), Sign::Zero);
        let p = center([a, b, q, c]).unwrap().0.map(f64::from);
        assert_ne!(orient3d_explicit(a, b, q, p), Sign::Negative);
        assert_ne!(orient3d_explicit(a, q, c, p), Sign::Negative);
    }

    #[test]
    fn a_geometric_fold_is_preserved_at_small_and_large_coordinates() {
        for y in [0.25_f32, 4096.0] {
            let at = |x, y: f32, z| [x, y, z].map(f64::from);
            let rim = [
                at(0., y, 0.),
                at(0., y, 1.),
                at(0.5, y + 0.001, 1.),
                at(1., y, 1.),
            ];
            assert!(center(rim).is_none());
        }
    }
}
