// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// ROUTER-8 / #7781: original bodies remain independent of the shared helper.
use super::*;

fn legacy_nalgebra(
    origin: Point3<f64>,
    dir: &Vector3<f64>,
    a: Point3<f64>,
    b: Point3<f64>,
    c: Point3<f64>,
) -> Option<f64> {
    const EPS: f64 = 1e-9;
    let e1 = b - a;
    let e2 = c - a;
    let pvec = dir.cross(&e2);
    let det = e1.dot(&pvec);
    if det.abs() < EPS {
        return None; // ray parallel to the triangle plane
    }
    let inv_det = 1.0 / det;
    let tvec = origin - a;
    let u = tvec.dot(&pvec) * inv_det;
    if !(-EPS..=1.0 + EPS).contains(&u) {
        return None;
    }
    let qvec = tvec.cross(&e1);
    let v = dir.dot(&qvec) * inv_det;
    if v < -EPS || u + v > 1.0 + EPS {
        return None;
    }
    Some(e2.dot(&qvec) * inv_det)
}

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

#[allow(non_snake_case)]
fn legacy_array(point: V3, RAY_DIR: V3, a: V3, b: V3, c: V3) -> Option<f64> {
    struct Triangle {
        p: [V3; 3],
    }
    for t in [Triangle { p: [a, b, c] }] {
        let e1 = sub(t.p[1], t.p[0]);
        let e2 = sub(t.p[2], t.p[0]);
        let pvec = cross(RAY_DIR, e2);
        let det = dot(e1, pvec);
        if det.abs() < 1.0e-12 {
            continue;
        }
        let inv = 1.0 / det;
        let tvec = sub(point, t.p[0]);
        let u = dot(tvec, pvec) * inv;
        if !(-1.0e-9..=1.0 + 1.0e-9).contains(&u) {
            continue;
        }
        let qvec = cross(tvec, e1);
        let v = dot(RAY_DIR, qvec) * inv;
        if v < -1.0e-9 || u + v > 1.0 + 1.0e-9 {
            continue;
        }
        let dist = dot(e2, qvec) * inv;
        return Some(dist);
    }
    None
}

struct Stream(u64);
impl Stream {
    fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        let unit = (self.0 >> 11) as f64 / (1u64 << 53) as f64;
        match self.0 % 11 {
            0 => 0.0,
            1 => -0.0,
            2 => (unit - 0.5) * 2.0e6,
            3 => (unit - 0.5) * 1.0e-6,
            _ => (unit - 0.5) * 20.0,
        }
    }
    fn v(&mut self) -> V3 {
        [self.next(), self.next(), self.next()]
    }
}

fn compare(o: V3, d: V3, a: V3, b: V3, c: V3) -> bool {
    let mesh = legacy_nalgebra(o.into(), &d.into(), a.into(), b.into(), c.into());
    let prism = legacy_array(o, d, a, b, c);
    for (old, det_eps) in [(mesh, 1e-9), (prism, 1e-12)] {
        assert_eq!(
            old.map(f64::to_bits),
            ray_triangle_param(o, d, a, b, c, det_eps, 1e-9).map(f64::to_bits),
            "o={o:?} d={d:?} triangle={:?} det_eps={det_eps}",
            [a, b, c]
        );
    }
    mesh.is_some()
}

#[test]
fn c2_5b_ray_seeded_bits_match_both_legacy_callers() {
    let mut s = Stream(0x9E37_79B9_7F4A_7C15);
    let mut hits = 0;
    for i in 0..200_000 {
        let (mut o, a, b, c) = (s.v(), s.v(), s.v(), s.v());
        let d: V3 = if i % 2 == 0 {
            PARITY_DIR_A.into()
        } else {
            s.v()
        };
        if i % 3 == 0 {
            for k in 0..3 {
                o[k] = a[k] * 0.2 + b[k] * 0.3 + c[k] * 0.5 - d[k] * 3.0;
            }
        }
        hits += usize::from(compare(o, d, a, b, c));
    }
    assert!(hits > 10_000, "hit coverage: {hits}");
}

#[test]
fn c2_5b_ray_thresholds_degenerate_nonfinite_and_signed_zero() {
    let around = |x: f64| [x.next_down(), x, x.next_up()];
    for z in [0.0, -0.0, 5.0e6] {
        let (a, b, c) = ([0.0, 0.0, z], [1.0, 0.0, z], [0.0, 1.0, z]);
        for det in [1e-9, 1e-12] {
            for dz in around(det).into_iter().chain(around(-det)) {
                compare([0.2, 0.3, z - 1.0], [0.0, -0.0, dz], a, b, c);
            }
        }
        for edge in [-1e-9, 0.0, 1.0, 1.0 + 1e-9] {
            for u in around(edge) {
                for v in [-1e-9, 0.0, 0.3, 1.0 - u + 1e-9] {
                    compare([u, v, z - 1.0], [0.0, 0.0, 1.0], a, b, c);
                }
            }
        }
        for d in [[0.0; 3], [-0.0; 3], [1.0, 0.0, 0.0], [0.0, 0.0, 1.0]] {
            compare([0.2, 0.3, z], d, a, b, c);
            compare([0.2, 0.3, z], d, a, a, a);
            compare([0.2, 0.3, z], d, a, b, b);
        }
        for special in [f64::NAN, -f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            for which in 0..5 {
                for axis in 0..3 {
                    let mut args = [[0.2, 0.3, z - 1.0], [0.0, 0.0, 1.0], a, b, c];
                    args[which][axis] = special;
                    compare(args[0], args[1], args[2], args[3], args[4]);
                }
            }
        }
    }
}

// #7781 R3 / ROUTER-8: both former f64 literal spellings have these exact bits.
#[test]
fn c2_5_finish_shared_ray_keeps_both_legacy_directions() {
    let legacy_array: V3 = [0.573_257_1, 0.665_412_3, 0.477_889_5];
    let legacy_vector = Vector3::<f64>::new(0.573_257_1, 0.665_412_3, 0.477_889_5);
    assert_eq!(
        PARITY_RAY_DIR.map(f64::to_bits),
        legacy_array.map(f64::to_bits)
    );
    let vector: V3 = PARITY_DIR_A.into();
    let legacy: V3 = legacy_vector.into();
    assert_eq!(vector.map(f64::to_bits), legacy.map(f64::to_bits));
    assert_eq!(vector.map(f64::to_bits), PARITY_RAY_DIR.map(f64::to_bits));
}

/// A box from the origin to `corner`, which `f32` holds exactly.
fn box_at_origin(corner: V3) -> Mesh {
    let mut mesh = Mesh::new();
    for v in crate::kernel::arrangement::box_mesh([0.0; 3], corner).iter().flatten() {
        mesh.indices.push((mesh.positions.len() / 3) as u32);
        mesh.positions.extend(v.map(|c| c as f32));
    }
    mesh
}

/// Every direction with components up to 2, from every point in and around a
/// cube that is not on it. Many of these rays meet a face diagonal, an edge or a
/// corner, and both triangles there used to count the crossing.
#[test]
fn a_ray_through_an_edge_crosses_the_surface_once() {
    let cube = box_at_origin([4.0; 3]);
    let range = |lo: i32, hi: i32| {
        (lo..=hi).flat_map(move |x| (lo..=hi).flat_map(move |y| (lo..=hi).map(move |z| [x, y, z])))
    };
    for p in range(-1, 5) {
        let inside = p.iter().all(|c| (1..=3).contains(c));
        if !inside && p.iter().all(|c| (0..=4).contains(c)) {
            continue; // on the surface
        }
        for dir in range(-2, 2).filter(|&d| d != [0; 3]) {
            let odd = parity_along(&cube, p.map(f64::from).into(), dir.map(f64::from).into());
            assert_eq!(odd, inside, "from {p:?} along {dir:?}");
        }
    }
}

/// The same with the direction production uses.
#[test]
fn a_point_whose_ray_meets_a_face_diagonal_is_inside_the_opening() {
    let mesh = box_at_origin([987.0, 255.0, 2517.0].map(|c| c / 1024.0));
    let point = [649.0, 17.0, 2007.0].map(|c| c / 1024.0).into();
    assert!(point_inside_mesh(&mesh, point));
    assert_eq!(point_inside_mesh_agreed(&mesh, point), Some(true));
}

/// The square `|x| + |y| <= 1` in the plane z = 1, with a sliver of height `h` along
/// its diagonal.
fn square_with_a_sliver(h: f64) -> [[V3; 3]; 4] {
    let (a, b, m) = ([-1.0, 0.0, 1.0], [1.0, 0.0, 1.0], [0.0, h, 1.0]);
    let (low, high) = ([0.0, -1.0, 1.0], [0.0, 1.0, 1.0]);
    [[b, a, low], [a, b, m], [b, high, m], [high, a, m]]
}

fn crossings(tris: &[[V3; 3]], origin: V3, dir: V3, det_eps: f64) -> usize {
    let ray = ParityRay::new(origin, dir, det_eps);
    tris.iter().filter(|t| ray.crosses(t)).count()
}

/// The float test cannot tell the sides of a sliver's edge apart, or skips it. The
/// exact side gives the crossing to one triangle: the ray through the shared edge
/// was counted nowhere for the thinnest ones and twice for those a bit thicker.
#[test]
fn a_ray_through_the_edge_of_a_sliver_crosses_the_surface_once() {
    let origin = [-2.42890165743609, -1.8165755789999998, -0.30463833500000015];
    assert_eq!(crossings(&square_with_a_sliver(1e-7), origin, PARITY_RAY_DIR, 1e-9), 1);
    for h in [1e-3, 1e-5, 1e-6, 1e-7, 1e-8, 1e-10, 1e-14, 1e-40] {
        for flip in [false, true] {
            let mut tris = square_with_a_sliver(h);
            if flip {
                tris.iter_mut().for_each(|t| t.swap(1, 2));
            }
            for (det_eps, dir) in [1e-9, 1e-12].into_iter().flat_map(|e| [(e, [0.0, 0.0, 1.0]), (e, PARITY_RAY_DIR)]) {
                for x in [-0.5, 0.0, 0.25] {
                    for y in [0.0, h * 0.25, h, 2.0 * h, -h] {
                        let along = |t: f64| std::array::from_fn(|k| [x, y, 1.0][k] + t * dir[k]);
                        let name = format!("h {h} flip {flip} eps {det_eps} dir {dir:?} at {x}, {y}");
                        for t in [1.0, 2.3] {
                            assert_eq!(crossings(&tris, along(-t), dir, det_eps), 1, "{name}");
                            assert_eq!(crossings(&tris, along(t), dir, det_eps), 0, "behind: {name}");
                        }
                    }
                }
            }
        }
    }
}

/// The same square closed to a pyramid with its tip at z = -1. Every ray leaves it
/// at the sliver.
#[test]
fn a_point_whose_ray_leaves_through_a_sliver_is_inside() {
    let tip = [0.0, 0.0, -1.0];
    for h in [1e-5, 1e-6, 1e-7, 1e-8, 1e-10] {
        let [bottom, sliver, right, left] = square_with_a_sliver(h);
        let (a, b, low, high) = (sliver[0], sliver[1], bottom[2], right[1]);
        let tris = [bottom, sliver, right, left, [b, low, tip], [low, a, tip], [a, high, tip], [high, b, tip]];
        for i in 0..1500 {
            let (x, y) = (f64::from(i % 50) * 0.01 - 0.25, h * f64::from(i % 7) / 6.0);
            let t = 0.1 + f64::from(i / 50) * 0.01;
            let point = std::array::from_fn(|k| [x, y, 1.0][k] - t * PARITY_RAY_DIR[k]);
            for det_eps in [1e-9, 1e-12] {
                let n = crossings(&tris, point, PARITY_RAY_DIR, det_eps);
                assert_eq!(n, 1, "h {h} eps {det_eps} point {point:?}");
            }
        }
    }
}

/// Far from the origin `origin + dir` is rounded, so the exact test sees a line that is
/// turned a little. The float test must use that line too: here the two triangles at an
/// edge differ in size, one is decided by each test, and the ray was counted nowhere.
#[test]
fn a_far_ray_through_an_edge_crosses_the_surface_once() {
    let at = |x: f64, y: f64| [3e5 + x, 1.5e5 + y, 8.0];
    let tris = [[at(1.0, 0.0), at(-1.0, 0.0), at(0.0, -100.0)], [at(-1.0, 0.0), at(1.0, 0.0), at(0.0, 1.0)]];
    for i in 0..400 {
        let on = at(f64::from(i / 20) * 0.04 - 0.4, f64::from(i % 20 - 10) * 1.8e-10);
        let origin = std::array::from_fn(|k| on[k] - 300.0 * PARITY_RAY_DIR[k]);
        assert_eq!(crossings(&tris, origin, PARITY_RAY_DIR, 1e-9), 1, "{i}: {origin:?}");
    }
}

/// Close to the origin the float distance of a hit inside a sliver can have the wrong
/// sign. The first hit is 9e-7 m ahead on a triangle 7.6 m long and 3 nm high, and the
/// float puts it 3e-7 m behind. The second is 2e-7 m behind, and it puts it 5e-6 m ahead:
/// more than the slack at the edges, which is no bound for a distance.
#[test]
fn the_side_of_a_close_hit_on_a_sliver_is_exact() {
    let ahead = [
        [4.776126646294198, 7.34176144774557, 5.538679196280926],
        [-0.038417335138720164, 5.121748117118036, 0.8436825292104667],
        [-0.3753147823146281, 4.96640280814587, 0.5151503942628071],
    ];
    let origin = [0.6788844676881644, 5.45249966051862, 1.5431734736571188];
    assert_eq!(crossings(&[ahead], origin, PARITY_RAY_DIR, 1e-9), 1);
    let behind = [
        [5608.020950317383, -1078.0990142822266, 29273.41014099121],
        [5831.835357666016, -883.8987579345703, 29429.88555908203],
        [5771.498458862305, -936.2521514892578, 29387.702209472656],
    ];
    let origin = [5795.576276617356, -915.3601960951993, 29404.53573945984];
    assert_eq!(crossings(&[behind], origin, PARITY_RAY_DIR, 1e-9), 0);
}

/// A probe on a face lies ahead of it or behind it by rounding alone. These three are caps of
/// real cuts, 0.1 to 0.4 nm behind a face of their wall. Counting those hits opened both walls.
#[test]
fn a_face_within_a_nanometre_of_the_probe_is_not_ahead() {
    let dental_clinic_1311 = [
        (
            [-0.46962180782508095, 28.536942951654865, 8.527581970235374],
            [
                [0.11300000548362732, 28.493000030517578, 8.471378326416016],
                [0.11300000548362732, 28.682044982910156, 8.471378326416016],
                [-1.8152226209640503, 28.493000030517578, 8.657387733459473],
            ],
        ),
        (
            [-0.7930773460461268, 28.733063542458574, 8.558784736672894],
            [
                [0.11300000548362732, 28.760000228881836, 8.471378326416016],
                [-7.146491050720215, 28.760000228881836, 9.17167854309082],
                [-1.8152226209640503, 28.493000030517578, 8.657387733459473],
            ],
        ),
    ];
    let rvt01_37347 = (
        [-19.26088339057838, -0.006489857172747172, 2.2899957847595216],
        [
            [-19.899953842163086, -0.006489857099950314, 2.299987554550171],
            [-18.94695472717285, -0.006489857099950314, 2.279995918273926],
            [-18.94695472717285, -0.006489857099950314, 2.299987554550171],
        ],
    );
    for (probe, face) in dental_clinic_1311.into_iter().chain([rvt01_37347]) {
        assert_eq!(crossings(&[face], probe, PARITY_RAY_DIR, 1e-12), 0, "{probe:?}");
    }
}

/// The same limit holds at an edge, where the exact test decides, and beside it.
#[test]
fn the_nanometre_ahead_of_the_probe_is_the_same_at_an_edge() {
    let [a, b, c, d] = [[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0]];
    let square = [[a, b, c], [a, c, d]];
    for x in [0.25, 0.375, 0.5, 0.625, 0.75] {
        for (ahead, expected) in [(-4e-10, 0), (0.0, 0), (4e-10, 0), (1.6e-9, 1), (1e-6, 1)] {
            let probe = std::array::from_fn(|k| [x, 0.5, 1.0][k] - ahead * PARITY_RAY_DIR[k]);
            for det_eps in [1e-9, 1e-12] {
                assert_eq!(crossings(&square, probe, PARITY_RAY_DIR, det_eps), expected, "{x} {ahead}");
            }
        }
    }
}

/// The determinant of this sliver rounds to zero, and so does the numerator of the first
/// coordinate: 0 / 0 would be read as a miss. The exact side sees the crossing.
#[test]
fn a_sliver_with_a_determinant_of_zero_is_crossed_without_a_floor() {
    let sliver = [
        [0.2570208096732358, 3.554615722936142, 3.7894299443307826],
        [0.6066784686025681, 3.695562750805438, 4.3639194349633055],
        [0.8871916078296775, 3.8086376177293104, 4.824804092727606],
    ];
    // With its first nanometre this is [0.08149419049150264, 2.6122831840477154, 2.944028033482951].
    let origin = [0.08149419018999134, 2.6122831834903875, 2.9440280327090607];
    let dir = [0.3015113, 0.5573281, 0.7738901];
    for det_eps in [1e-9, 0.0] {
        assert_eq!(crossings(&[sliver], origin, dir, det_eps), 1, "floor {det_eps}");
    }
}

/// A triangle without area is not crossed: two equal corners, also on the ray itself,
/// or three on one line, also through the ray's start.
#[test]
fn a_triangle_without_area_is_not_crossed() {
    let origin = [0.25, 0.5, -1.0];
    let far = v3::add(origin, PARITY_RAY_DIR);
    let mut flat = vec![];
    for a in [origin, far, [1.0, 2.0, 0.5]] {
        for b in [origin, far, [1.0, 2.0, 0.5], [-3.0, 0.75, 4.0]] {
            flat.extend([[a, a, b], [a, b, a], [b, a, a]]);
        }
    }
    for a in [origin, [1.0, 2.0, 0.5], [0.5, 1.0, -0.25]] {
        let step = [0.5, 0.25, 0.125];
        flat.push([v3::sub(a, step), v3::add(a, step), v3::add(v3::add(a, step), step)]);
    }
    for t in &flat {
        assert_eq!(crossings(&[*t], origin, PARITY_RAY_DIR, 1e-9), 0, "{t:?}");
    }
}

/// A 25 mm panel `y` metres from the origin, snapped to the kernel grid as the router
/// hands it over, and an opening that ends `short` metres before its outer face.
fn panel_and_opening(y: f64, short: f64) -> (Mesh, Mesh) {
    let solid = |min: [f64; 3], max: [f64; 3], place: fn(f64) -> f64| {
        crate::GeometryRouter::make_box_mesh(Point3::from(min.map(place)), Point3::from(max.map(place)))
    };
    let single = |c: f64| f64::from(c as f32);
    (
        solid([0.0, y, 0.0], [5.07, y + 0.025, 2.39], |c| crate::kernel::mesh_bridge::snap(f64::from(c as f32))),
        solid([0.0, y - 0.05, 0.0], [5.07, y + 0.025 - short, 2.39], single),
    )
}

/// #14594: at 43.9775 m the panel's face lies halfway between two grid planes, so the
/// snap moves it half a cell off the opening's face, and half a cell back ends on it.
#[test]
fn an_opening_engulfs_a_panel_whose_face_snapped_half_a_cell_away() {
    let half_cell = crate::kernel::mesh_bridge::SNAP_GRID * 0.5;
    let (panel, opening) = panel_and_opening(43.9525, 0.0);
    let gap = f64::from(panel.bounds().1.y) - f64::from(opening.bounds().1.y);
    assert_eq!(gap, half_cell, "premise: a tie between two grid planes");
    let near = 0.475 + half_cell; // A tie close to the origin.
    // Far out the f32 step takes over from the cell: 7.8 mm at 100 km, where the
    // retry reaches almost to the middle of the panel.
    for y in [0.0, near, 33.0, 43.9525, 44.0, 50.0, 60.0, 70.0, 100.0, 200.0, 1.0e3, 1.0e4, 1.0e5] {
        let (panel, opening) = panel_and_opening(y, 0.0);
        assert!(opening_engulfs_host_solid(&panel, &opening), "{y} m from the origin");
    }
}

/// The wider retry must not swallow a strip the opening leaves.
#[test]
fn an_opening_that_leaves_a_thin_strip_engulfs_nothing() {
    let strips = [(0.0, 1.0e-4), (33.0, 1.0e-4), (43.9525, 1.0e-4), (100.0, 1.0e-4), (1.0e3, 1.0e-3), (1.0e4, 5.0e-3)];
    for (y, strip) in strips {
        let (panel, opening) = panel_and_opening(y, strip);
        assert!(!opening_engulfs_host_solid(&panel, &opening), "{strip} m strip, {y} m from the origin");
    }
}

/// Two placements of one face can round to neighbouring f32, on top of the snap. Together
/// that stays below a whole cell up to 64 m from the origin, where the f32 step is a quarter of it.
#[test]
fn an_opening_one_f32_step_short_of_the_panel_still_engulfs_it() {
    for y in [1.0, 10.0, 33.0, 43.9525, 63.0] {
        let (panel, mut opening) = panel_and_opening(y, 0.0);
        let face = opening.bounds().1.y;
        for p in opening.positions.chunks_exact_mut(3).filter(|p| p[1] == face) {
            p[1] = face.next_down();
        }
        assert!(opening_engulfs_host_solid(&panel, &opening), "{y} m from the origin");
    }
}

/// Both faces on the kernel's grid and one cell apart: no snap moved them, so the strip
/// between them is real. Beyond 64 m a cell is two f32 steps or fewer.
#[test]
fn a_strip_of_one_whole_grid_cell_is_not_swallowed_14594() {
    let cell = crate::kernel::mesh_bridge::SNAP_GRID;
    for y in [0.0, 1.0, 32.0, 43.0, 64.0, 100.0, 127.0, 128.0, 200.0] {
        let host = crate::GeometryRouter::make_box_mesh(Point3::new(0.0, y, 0.0), Point3::new(5.0, y + 0.125, 2.0));
        let opening = |top: f64| crate::GeometryRouter::make_box_mesh(Point3::new(-1.0, y - 1.0, -1.0), Point3::new(6.0, top, 3.0));
        let short = opening(y + 0.125 - cell);
        assert_eq!(f64::from(host.bounds().1.y) - f64::from(short.bounds().1.y), cell, "premise: both faces are exact");
        assert!(!opening_engulfs_host_solid(&host, &short), "{y} m from the origin");
        assert!(opening_engulfs_host_solid(&host, &opening(y + 0.125)), "{y} m: a flush opening covers it");
    }
}
