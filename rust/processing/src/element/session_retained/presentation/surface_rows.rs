// SPDX-License-Identifier: MPL-2.0
//! Pure row arithmetic of the face-set surface slice (#8291).

/// The authored row a persistent face role names, ignoring any band qualifier.
pub(super) fn row_of(role: &str) -> Option<u32> {
    role.split(';').next()?.strip_prefix("row(")?.strip_suffix(')')?.parse().ok()
}

/// Weights of `p` over a planar triangle's corners; `None` for a degenerate triangle.
pub(super) fn barycentric(p: [f64; 3], t: &[[f64; 3]; 3]) -> Option<[f64; 3]> {
    let (a, b, c) = (nalgebra::Vector3::from(t[0]), nalgebra::Vector3::from(t[1]), nalgebra::Vector3::from(t[2]));
    let (e, f, q) = (b - a, c - a, nalgebra::Vector3::from(p) - a);
    // Cross products: Gram products cancel away a thin triangle's small positive area.
    let normal = e.cross(&f);
    let det = normal.dot(&normal);
    if !det.is_finite() || det == 0. { return None; }
    let (v, w) = (q.cross(&f).dot(&normal) / det, e.cross(&q).dot(&normal) / det);
    // A finite but tiny `det`, or a far-off `p`, can still overflow the weights.
    let weights = [1. - v - w, v, w];
    weights.iter().all(|weight| weight.is_finite()).then_some(weights)
}

#[cfg(test)]
mod tests {
    use super::barycentric;

    // #14048: the determinant guard alone let overflowed weights through as `Some`.
    #[test]
    fn overflowing_weights_are_none_not_infinite() {
        let unit = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
        assert_eq!(barycentric([0.25, 0.25, 0.], &unit), Some([0.5, 0.25, 0.25]));
        // Both weights are finite; their complement overflows to -inf.
        assert_eq!(barycentric([1e308, 1e308, 0.], &unit), None);
        // det = 1e-320 is finite and non-zero, but v = 1e160 / 1e-160 overflows.
        let thin = [[0., 0., 0.], [1e-160, 0., 0.], [0., 1., 0.]];
        assert_eq!(barycentric([1e160, 0., 0.], &thin), None);
    }
}
