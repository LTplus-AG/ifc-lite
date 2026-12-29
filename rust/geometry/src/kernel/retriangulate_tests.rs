// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::rational::point_of;
use super::super::retriangulate_recover::recover_subsegment;
use super::super::Lpi;
use super::*;

#[test]
fn phase_a_picks_a_nonzero_axis_and_winding() {
    // horizontal triangle (normal +Z) → drop Z
    let t = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
    let (axis, w) = projection_axis(&t).unwrap();
    assert_eq!(axis, DropAxis::Z);
    assert_ne!(w, Sign::Zero);
    // vertical triangle in y=0 (normal +Y) → drop Y
    let t2 = [[0., 0., 0.], [0., 0., 1.], [1., 0., 0.]];
    assert_eq!(projection_axis(&t2).unwrap().0, DropAxis::Y);
    // degenerate (collinear) → None in every projection
    let t3 = [[0., 0., 0.], [1., 1., 1.], [2., 2., 2.]];
    assert!(projection_axis(&t3).is_none());
}

#[test]
fn phase_a_is_deterministic_on_a_45_degree_face() {
    // normal ∝ (1,1,0)/√2 — |n_x| == |n_y|, so the index tiebreak alone (never
    // the f64 magnitude) must pick X before Y, exactly, on every platform.
    // Assert the CHOSEN axis: comparing two calls to a pure function is a
    // tautology that survives a reversed `ia.cmp(&ib)`.
    let t = [[0., 0., 0.], [1., -1., 0.], [1., -1., 2.]];
    assert_eq!(axis_candidates(&t)[..2], [DropAxis::X, DropAxis::Y]);
    assert_eq!(projection_axis(&t).expect("not degenerate").0, DropAxis::X);
}

#[test]
fn phase_b_canonical_order_is_independent_of_input_order() {
    let t = [[0., 0., 0.], [4., 0., 0.], [0., 4., 0.]]; // z=0
    // an LPI at (1,1,0) (in T's plane)
    let lpi = ImplicitPoint::Lpi(Lpi {
        p: [1., 1., -1.],
        q: [1., 1., 1.],
        r: [0., 0., 0.],
        s: [1., 0., 0.],
        t: [0., 1., 0.],
    });
    let c1 = Constraint { a: e([2., 0., 0.]), b: e([0., 2., 0.]) };
    let c2 = Constraint { a: lpi, b: e([3., 0., 0.]) };
    let materialise = |cons: Vec<Constraint>| {
        let mut it = Interner::new();
        let canon = canonicalize(&RetriInput { tri: t, constraints: cons, points: Vec::new() }, &mut it);
        canon
            .segments
            .iter()
            .map(|&(lo, hi)| (point_of(it.get(lo)), point_of(it.get(hi))))
            .collect::<Vec<_>>()
    };
    let forward = materialise(vec![c1.clone(), c2.clone()]);
    let backward = materialise(vec![c2.clone(), c1.clone()]);
    assert_eq!(forward, backward, "canonical segment order depends on input order");
    // a duplicate constraint is deduplicated
    let with_dup = materialise(vec![c1.clone(), c1.clone(), c2.clone()]);
    assert_eq!(with_dup.len(), 2, "duplicate constraint not deduped");
}

#[test]
fn phase_e_earcut_covers_a_concave_polygon_deterministically() {
    use super::super::rational::tri_area2;
    use num_rational::BigRational;
    use num_traits::Zero;
    // concave polygon (reflex at (2,1.5)) in z=0, wound CCW
    let pts = [[0., 0., 0.], [4., 0., 0.], [4., 3., 0.], [2., 1.5, 0.], [0., 3., 0.]];
    let mut it = Interner::new();
    let ring: Vec<Vid> = pts.iter().map(|&p| it.intern(e(p))).collect();
    let axis = DropAxis::Z;
    let pt = |v: Vid| point_of(it.get(v));
    let origin = point_of(&e([0., 0., 0.]));
    // polygon 2-area (shoelace) + orientation
    let mut poly2a = BigRational::zero();
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        poly2a += tri_area2(&pt(ring[i]), &pt(ring[j]), &origin, axis);
    }
    let w0 = if poly2a > BigRational::zero() { Sign::Positive } else { Sign::Negative };
    let tris = earcut(&it, &ring, axis, w0);
    assert_eq!(tris.len(), ring.len() - 2, "wrong triangle count");
    for &tri in &tris {
        assert_eq!(
            orient2d_v(&it, tri[0], tri[1], tri[2], axis),
            w0,
            "earcut triangle not oriented w0"
        );
    }
    let area_sum = tris
        .iter()
        .fold(BigRational::zero(), |acc, &t| acc + tri_area2(&pt(t[0]), &pt(t[1]), &pt(t[2]), axis));
    assert_eq!(area_sum, poly2a, "earcut does not exactly cover the polygon");
    // determinism: rotating the ring's start vertex yields the SAME triangle set
    let mut rotated = ring.clone();
    rotated.rotate_left(2);
    let tris2 = earcut(&it, &rotated, axis, w0);
    let canon = |ts: &[SubTri]| {
        let mut v: Vec<_> = ts
            .iter()
            .map(|&t| {
                let mut s = [pt(t[0]), pt(t[1]), pt(t[2])];
                s.sort();
                s
            })
            .collect();
        v.sort();
        v
    };
    assert_eq!(canon(&tris), canon(&tris2), "earcut depends on ring start vertex");
}

#[test]
fn phase_d_recovers_a_crossing_diagonal() {
    use super::super::rational::tri_area2;
    use num_rational::BigRational;
    use num_traits::Zero;
    let mut it = Interner::new();
    let a = it.intern(e([0., 0., 0.]));
    let b = it.intern(e([2., 0., 0.]));
    let c = it.intern(e([2., 2., 0.]));
    let d = it.intern(e([0., 2., 0.]));
    // a quad split by the diagonal a–c
    let mut mesh = Mesh2d {
        tris: vec![[a, b, c], [a, c, d]],
        axis: DropAxis::Z,
        w0: Sign::Positive,
        unrecovered: 0,
        audit_needed: false,
        coords: BTreeMap::new(),
    };
    let pt = |v: Vid| point_of(it.get(v));
    let origin = point_of(&e([0., 0., 0.]));
    let ring = [a, b, c, d];
    let quad_area = (0..4).fold(BigRational::zero(), |s, i| {
        s + tri_area2(&pt(ring[i]), &pt(ring[(i + 1) % 4]), &origin, DropAxis::Z)
    });
    // recover the OTHER diagonal b–d, which crosses a–c
    recover_subsegment(&mut mesh, &it, b, d);
    assert!(
        mesh.tris.iter().any(|t| t.contains(&b) && t.contains(&d)),
        "b–d was not recovered as an edge"
    );
    assert!(
        !mesh.tris.iter().any(|t| t.contains(&a) && t.contains(&c)),
        "the crossed diagonal a–c is still present"
    );
    for &tri in &mesh.tris {
        assert_eq!(
            orient2d_v(&it, tri[0], tri[1], tri[2], mesh.axis),
            mesh.w0,
            "recovered triangle not oriented w0"
        );
    }
    let sum = mesh
        .tris
        .iter()
        .fold(BigRational::zero(), |acc, &t| acc + tri_area2(&pt(t[0]), &pt(t[1]), &pt(t[2]), mesh.axis));
    assert_eq!(sum, quad_area, "recovery changed the covered area");
}

#[test]
fn phase_d_full_triangulate_satisfies_constraints_and_covers_t() {
    use super::super::rational::tri_area2;
    use num_rational::BigRational;
    use num_traits::Zero;
    let t = [[0., 0., 0.], [6., 0., 0.], [0., 6., 0.]];
    // an interior quad (1,1)(3,1)(3,3)(1,3); the (3,1)-(1,3) diagonal likely
    // crosses the (1,1)-(3,3) edge Phase C makes ⇒ exercises recovery.
    let cons = vec![
        Constraint { a: e([1., 1., 0.]), b: e([3., 1., 0.]) },
        Constraint { a: e([3., 1., 0.]), b: e([1., 3., 0.]) },
        Constraint { a: e([3., 3., 0.]), b: e([1., 3., 0.]) },
    ];
    let mut it = Interner::new();
    let mesh = triangulate(&RetriInput { tri: t, constraints: cons.clone(), points: Vec::new() }, &mut it).unwrap();
    // intern everything we need (mutable) BEFORE the read-only checks
    let cverts: Vec<(Vid, Vid)> =
        cons.iter().map(|c| (it.intern(c.a.clone()), it.intern(c.b.clone()))).collect();
    let corners = [it.intern(e(t[0])), it.intern(e(t[1])), it.intern(e(t[2]))];
    // every constraint is now an edge
    for &(s, tt) in &cverts {
        assert!(edge_exists(&mesh, s, tt), "constraint {s}-{tt} not satisfied as an edge");
    }
    // orientation + exact coverage of T
    let pt = |v: Vid| point_of(it.get(v));
    for &tri in &mesh.tris {
        assert_eq!(
            orient2d_v(&it, tri[0], tri[1], tri[2], mesh.axis),
            mesh.w0,
            "triangle not oriented w0"
        );
    }
    let sum = mesh
        .tris
        .iter()
        .fold(BigRational::zero(), |acc, &tr| acc + tri_area2(&pt(tr[0]), &pt(tr[1]), &pt(tr[2]), mesh.axis));
    let t_area = tri_area2(&pt(corners[0]), &pt(corners[1]), &pt(corners[2]), mesh.axis);
    assert_eq!(sum, t_area, "triangulation does not exactly cover T");
}

#[test]
fn retriangulation_manifest_is_pinned() {
    // PHASE F (G2) — the full-triangulation topology fingerprint, byte-identical
    // across x86_64/aarch64/wasm (re-pin + re-run the wasm cross-check if the
    // triangulation logic legitimately changes).
    const PINNED: u64 = 0xef5b_32fd_d838_4776;
    let m = super::retriangulation_manifest();
    assert_eq!(m, PINNED, "retriangulation topology manifest changed: 0x{m:016x}");
}
