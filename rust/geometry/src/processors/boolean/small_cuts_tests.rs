// SPDX-License-Identifier: MPL-2.0
//! Which small cuts have to be made, one cutter at a time (#16101).
use super::*;
use crate::kernel::arrangement::box_mesh;
use crate::kernel::mesh_bridge::{orient_outward, tris_to_mesh};
use crate::mesh_check::unpaired_edges;

fn block(min: V, max: V) -> Mesh {
    tris_to_mesh(&box_mesh(min, max))
}

fn volume(mesh: &Mesh) -> f64 {
    signed_volume_about(mesh, &volume_reference(mesh))
}

fn minus(host: &Mesh, cutter: &Mesh) -> Mesh {
    ClippingProcessor::with_unit_scale(1.0).subtract_operand(host, cutter).into_mesh().unwrap()
}

/// What becomes of a cutter that is the only one of its item.
fn kind(host: &Mesh, cutter: &Mesh, scale: f64) -> &'static str {
    if !cutter_below_skip_ratio(sides(&host.bounds()), sides(&cutter.bounds())) {
        return "large";
    }
    let convex = match cut_off(host, cutter, scale) {
        Ok(_) => return "section",
        Err(convex) => convex,
    };
    if apart(&host.bounds(), &cutter.bounds()) || convex.as_ref().is_some_and(|solid| solid.misses(host)) {
        return "nothing";
    }
    let held = [Small { cutter: cutter.clone(), convex }];
    if Part::of(host, scale).to_cut(host, &held)[0] { "cut" } else { "left out" }
}

fn in_units(mesh: &Mesh, scale: f64) -> Mesh {
    let mut mesh = mesh.clone();
    mesh.plane_tags = None;
    mesh.positions.iter_mut().for_each(|v| *v = (f64::from(*v) / scale) as f32);
    mesh
}

#[test]
fn the_shape_of_part_and_cutter_decides() {
    let wall = block([0.0; 3], [10.0, 0.2, 3.0]);
    let beam = block([0.0; 3], [9.0, 0.2, 0.5]);
    let plate = block([0.0; 3], [3.0, 2.0, 0.01]);
    for (name, host, min, max, expected) in [
        ("a niche in a wall", &wall, [2.0, 0.1, 1.0], [2.5, 0.3, 1.5], "cut"),
        ("a recess of 1.5 litres in its upper edge", &wall, [2.0, 0.0, 2.85], [2.1, 0.1, 3.0], "cut"),
        ("a recess of 0.3 litres in its upper edge", &wall, [2.0, 0.0, 2.97], [2.1, 0.1, 3.0], "left out"),
        ("a hole of 0.5 litres through it", &wall, [2.0, -0.1, 1.0], [2.05, 0.3, 1.05], "cut"),
        ("a hole of 0.4 litres through a plate", &plate, [1.0, 1.0, -0.1], [1.2, 1.2, 0.1], "cut"),
        ("the same, flush with both sides", &plate, [1.0, 1.0, 0.0], [1.2, 1.2, 0.01], "cut"),
        ("a dent of 0.2 litres in the plate", &plate, [1.0, 1.0, 0.005], [1.2, 1.2, 0.1], "left out"),
        ("a door", &wall, [2.0, -0.1, 0.0], [3.0, 0.3, 2.0], "large"),
        ("a hole of 32 litres in the web of a beam", &beam, [2.0, -0.1, 0.1], [2.8, 0.3, 0.3], "cut"),
        ("a hole of 0.5 litres in it", &beam, [2.0, -0.1, 0.1], [2.05, 0.3, 0.15], "cut"),
        ("a pocket of 1.5 litres in it", &beam, [2.0, -0.1, 0.1], [2.1, 0.15, 0.2], "left out"),
        ("a cope of 6 litres at its end", &beam, [-0.1, -0.1, 0.4], [0.3, 0.3, 0.6], "cut"),
        ("a cope of 1.6 litres at its end", &beam, [-0.1, -0.1, 0.42], [0.1, 0.3, 0.6], "left out"),
        ("a notch of 1.5 litres in its upper edge", &beam, [4.0, 0.1, 0.35], [4.1, 0.3, 0.6], "left out"),
        ("its end cut off", &beam, [8.7, -0.1, -0.1], [9.1, 0.3, 0.6], "section"),
        ("its end cut off but for a skin of 2 mm", &beam, [8.7, 0.002, -0.1], [9.1, 0.3, 0.6], "cut"),
        ("its end cut off but for a skin of 0.01 mm", &beam, [8.7, 0.000_01, -0.1], [9.1, 0.3, 0.6], "cut"),
        ("its end cut off, flush all round", &beam, [8.7, 0.0, 0.0], [9.0, 0.2, 0.5], "section"),
        ("a piece out of its middle", &beam, [4.0, -0.1, -0.1], [4.6, 0.3, 0.6], "section"),
        ("a block standing on the wall", &wall, [2.0, 0.0, 3.0], [2.5, 0.2, 3.5], "nothing"),
        ("a block beside the beam", &beam, [2.0, 0.2, 0.0], [2.5, 0.4, 0.5], "nothing"),
        ("a block against the end of the beam", &beam, [9.0, 0.0, 0.0], [9.5, 0.2, 0.5], "nothing"),
        ("a block against the end of the wall", &wall, [10.0, 0.0, 0.0], [10.2, 0.2, 0.9], "nothing"),
        ("a block far from the wall", &wall, [2.0, 5.0, 1.0], [2.5, 5.2, 1.5], "nothing"),
        ("a hollow of 25 litres inside the wall", &wall, [2.0, 0.05, 1.0], [2.5, 0.15, 1.5], "cut"),
    ] {
        let cutter = block(min, max);
        assert_eq!(kind(host, &cutter, 1.0), expected, "{name}");
        assert_eq!(kind(&in_units(host, 0.001), &in_units(&cutter, 0.001), 0.001), expected, "{name}, in millimetres");
    }
}

/// What is a litre in the file is never taken for less, in any unit.
#[test]
fn exactly_a_litre_is_cut() {
    let wall = block([0.0; 3], [10.0, 0.2, 3.0]);
    for scale in [1.0, 0.001, 0.0254] {
        for (height, expected) in [(0.1, "cut"), (0.099, "left out")] {
            let recess = block([2.0, -0.05, 1.0], [2.1, 0.1, 1.0 + height]);
            assert_eq!(kind(&in_units(&wall, scale), &in_units(&recess, scale), scale), expected, "{height} at {scale}");
        }
    }
}

/// A part that is exactly 0.9 m wide is flat wherever it lies, one 0.89 m wide never. The
/// recess takes 1.5 litres.
#[test]
fn rounding_does_not_decide_at_the_limit() {
    for at in [0.0, 0.1, 7.3, 123.456] {
        for (width, expected) in [(0.9, "cut"), (0.89, "left out")] {
            let host = block([at, at, at], [at + 10.0, at + 0.2, at + width]);
            let recess = block([at + 2.0, at - 0.1, at + 0.2], [at + 2.1, at + 0.1, at + 0.35]);
            assert_eq!(kind(&host, &recess, 1.0), expected, "{width} at {at}");
        }
    }
}

/// One cutter in two lengths of the same part, a tenth of the one and more than that of the
/// other: a large cut is made in any case, and so is this one.
#[test]
fn a_cutter_on_either_side_of_a_tenth_of_the_part() {
    let hole = block([2.0, -0.1, 0.1], [2.9, 0.3, 0.3]);
    for (length, expected) in [(8.99, "large"), (9.01, "cut")] {
        for height in [3.0, 0.5] {
            assert_eq!(kind(&block([0.0; 3], [length, 0.2, height]), &hole, 1.0), expected, "{length} x {height}");
        }
    }
}

/// The file cuts a pocket, then subtracts the same block again. That takes nothing. One
/// that is 2 thousandths of a millimetre larger is not skipped.
#[test]
fn a_cutter_in_a_pocket_that_is_already_cut_takes_nothing() {
    let slab = block([-28.0, -3.75, -1.125], [26.75, 3.75, 0.75]);
    let pocket = |more: f64, top: f64| block([21.125 - more, -0.375, -0.875], [21.875 + more, 0.375, top]);
    let cut = minus(&slab, &pocket(0.0, 1.0));
    assert!((volume(&slab) - volume(&cut) - 0.75 * 0.75 * 1.625).abs() < 1e-3, "the pocket is cut");
    assert_eq!(kind(&cut, &pocket(0.0, 0.75), 1.0), "nothing");
    assert_eq!(kind(&cut, &pocket(0.000_002, 0.75), 1.0), "cut");
    assert_eq!(kind(&slab, &pocket(0.0, 0.75), 1.0), "cut");
}

/// `mesh` turned about two axes and moved.
fn placed(mesh: &Mesh, turned: bool, by: V) -> Mesh {
    let (s, c) = if turned { (0.6, 0.8) } else { (0.0, 1.0) };
    let mut placed = mesh.clone();
    placed.plane_tags = None;
    for p in placed.positions.as_chunks_mut::<3>().0 {
        let [x, y, z] = p.map(f64::from);
        let (x, y) = (c * x - s * y, s * x + c * y);
        let (y, z) = (c * y - s * z, s * y + c * z);
        *p = [0, 1, 2].map(|k| ([x, y, z][k] + by[k]) as f32);
    }
    placed
}

fn tetrahedron([a, b, c, d]: [V; 4]) -> Mesh {
    tris_to_mesh(&orient_outward(vec![[a, b, c], [a, c, d], [b, a, d], [c, b, d]]))
}

/// "Takes nothing away" skips a cut without a record, so no doubtful case may end there:
/// none of these does, straight and turned, near the origin and far from it.
#[test]
fn a_doubtful_cutter_is_never_skipped_without_a_record() {
    let wall = block([0.0; 3], [12.0, 0.5, 3.0]);
    let pocket = minus(&wall, &block([4.0, 0.25, 1.0], [4.75, 0.625, 1.625]));
    let mut open = wall.clone();
    open.indices.truncate(open.indices.len() - 3);
    let mut without_a_side = wall.clone();
    // Both triangles of the face y = 0.5, behind the cutter.
    let kept: Vec<u32> = wall.indices.as_chunks::<3>().0.iter()
        .filter(|t| !t.iter().all(|&i| wall.positions[i as usize * 3 + 1] > 0.49)).flatten().copied().collect();
    assert_eq!(kept.len() + 6, wall.indices.len());
    without_a_side.indices = kept;
    let on_the_face = block([4.25, 0.5, 1.25], [4.75, 0.75, 1.75]);
    // In the pocket, clear of its sides, with one corner in the wall if `reach` is above 0.
    let spike = |reach: f64| tetrahedron([[4.1, 0.375, 1.1], [4.4, 0.375, 1.5], [4.7, 0.375, 1.1], [4.4, 0.25 - reach, 1.25]]);
    for turned in [false, true] {
        for by in [[0.0; 3], [40.0, -35.0, 7.0], [5000.0, 3000.0, 20.0]] {
            let far = by[0] > 1000.0;
            // `None`: it depends on the rounding.
            let beside = if turned { None } else { Some(true) };
            for (name, host, cutter, silent) in [
                ("one triangle missing, cutter on the face", &open, &on_the_face, Some(!turned)),
                ("the face missing, cutter behind it", &without_a_side, &on_the_face, Some(!turned)),
                ("0.05 mm into the part", &wall, &block([4.25, 0.499_95, 1.25], [4.75, 0.75, 1.75]), Some(false)),
                ("0.05 mm into the floor of the pocket", &pocket, &block([4.1, 0.249_95, 1.1], [4.7, 0.375, 1.5]), Some(false)),
                ("in the pocket, one corner in the wall", &pocket, &spike(0.01), Some(false)),
                ("in the pocket, one corner 0.1 mm in the wall", &pocket, &spike(0.0001), Some(false)),
                ("exactly on the face", &wall, &on_the_face, beside),
                ("in the pocket, clear of the wall", &pocket, &spike(-0.01), Some(!far)),
            ] {
                // Far from the origin 0.05 mm are less than the corners can tell.
                if far && name.starts_with("0.05") {
                    continue;
                }
                let kind = kind(&placed(host, turned, by), &placed(cutter, turned, by), 1.0);
                if let Some(silent) = silent {
                    assert_eq!(kind == "nothing", silent, "{name}, turned {turned}, by {by:?}: {kind}");
                }
            }
        }
    }
    // A hundredth of a millimetre is a cut like any other.
    let shallow = block([4.2, 0.499_99, 1.2], [4.8, 0.6, 1.8]);
    assert_eq!(kind(&wall, &shallow, 1.0), "left out");
    let slab = block([0.0; 3], [4000.0, 1000.0, 200.0]);
    assert_eq!(kind(&slab, &block([1000.0, 300.0, 199.99], [1300.0, 600.0, 210.0]), 0.001), "left out");
    // A cutter around the whole part is no small one, and not "nothing" by itself either.
    let around = block([-1.0; 3], [13.0, 1.5, 4.0]);
    assert_eq!(kind(&wall, &around, 1.0), "large");
    let solid = Convex::of(&around, CONTACT_M).unwrap();
    assert!(!solid.misses(&wall) && solid.through(&wall, CONTACT_M).is_none());
}

/// The corner of the box around this cutter lies outside both solids, and no face of the
/// part is in it. It takes 85 litres.
#[test]
fn a_cutter_closed_in_by_the_part_is_cut() {
    let corner = |size: f64, at: f64| tetrahedron([[at; 3], [at + size, at, at], [at, at + size, at], [at, at, at + size]]);
    let (host, cutter) = (corner(10.0, 0.0), corner(0.8, 3.0));
    assert_eq!(kind(&host, &cutter, 1.0), "cut");
    let recorder = BooleanClippingProcessor::with_skip_small_cuts(true);
    let convex = cut_off(&host, &cutter, 1.0).unwrap_err();
    let left = settle(&recorder, host.clone(), vec![Small { cutter, convex }], 1.0);
    assert!((volume(&host) - volume(&left) - 0.8_f64.powi(3) / 6.0).abs() < 1e-3);
}

#[test]
fn a_cut_through_the_section_is_exact() {
    let beam = block([0.0; 3], [9.0, 0.2, 0.5]);
    for (min, max, left) in [
        ([8.7, -0.1, -0.1], [9.1, 0.3, 0.6], 0.87),
        ([4.0, -0.1, -0.1], [4.6, 0.3, 0.6], 0.84),
    ] {
        let mesh = cut_off(&beam, &block(min, max), 1.0).unwrap();
        assert!((volume(&mesh) - left).abs() < 1e-6, "{} is not {left}", volume(&mesh));
    }
    // In millimetres, with a skin of 0.01 beside the cutter: 1.5 cm3 that are not cut away.
    let (beam, cutter) = (block([0.0; 3], [9000.0, 200.0, 500.0]), block([8700.0, 0.01, -100.0], [9100.0, 300.0, 600.0]));
    let held = vec![Small { convex: cut_off(&beam, &cutter, 0.001).unwrap_err(), cutter }];
    let recorder = BooleanClippingProcessor::with_skip_small_cuts(true);
    let mesh = settle(&recorder, beam, held, 0.001);
    assert!((volume(&mesh) - 0.87e9 - 1500.0).abs() < 20.0, "{}", volume(&mesh));
}

/// `mesh` turned by 2 degrees about two axes, as a beam may lie in its own item. At 3
/// degrees the box of the one here is a metre high, and it counts as flat.
fn tilted(mesh: &Mesh) -> Mesh {
    let (s, c) = 2.0_f64.to_radians().sin_cos();
    let mut tilted = mesh.clone();
    tilted.plane_tags = None;
    for p in tilted.positions.as_chunks_mut::<3>().0 {
        let [x, y, z] = p.map(f64::from);
        let (x, y) = (c * x - s * y, s * x + c * y);
        *p = [c * x - s * z, y, s * x + c * z].map(|v| v as f32);
    }
    tilted
}

/// The box of a beam that lies at an angle in its item says little about its section.
#[test]
fn a_cut_through_the_section_is_made_at_any_angle() {
    let beam = block([0.0; 3], [9.0, 0.2, 0.5]);
    // A piece out of the middle that is wider at the top: its two faces are not parallel.
    let mut wedge = block([4.0, -0.1, -0.1], [4.6, 0.3, 0.6]);
    wedge.positions.as_chunks_mut::<3>().0.iter_mut().filter(|p| p[0] > 4.5 && p[2] > 0.5).for_each(|p| p[0] += 0.1);
    // A notch with two faces that meet at half the height, and the beam goes on below.
    let prism = |y: f64| [[4.0, y, 0.6], [4.6, y, 0.6], [4.3, y, 0.25]];
    let ([a, b, c], [d, e, f]) = (prism(-0.1), prism(0.3));
    let notch = tris_to_mesh(&orient_outward(vec![
        [a, c, b], [d, e, f], [a, b, e], [a, e, d], [b, c, f], [b, f, e], [c, a, d], [c, d, f],
    ]));
    // An end cut by a cutter with a dent in its far side, so it is not convex.
    let dented = minus(&block([8.6, -0.1, -0.1], [9.2, 0.3, 0.6]), &block([9.1, 0.05, 0.1], [9.3, 0.15, 0.3]));
    // The litres are those of the file: what the cutter and the beam share.
    for (name, cutter, expected, litres) in [
        ("its end cut off", &block([8.7, -0.1, -0.1], [9.1, 0.3, 0.6]), "section", 30.0),
        ("a piece out of its middle", &block([4.0, -0.1, -0.1], [4.6, 0.3, 0.6]), "section", 60.0),
        ("a wedge out of its middle", &wedge, "either", 65.0),
        ("its end cut off by a cutter with a dent", &dented, "cut", 40.0),
        ("a notch", &notch, "cut", 75.0 / 7.0),
        ("a cope at its end", &block([-0.1, -0.1, 0.4], [0.3, 0.3, 0.6]), "cut", 6.0),
        ("a hole in its web", &block([2.0, -0.1, 0.1], [2.5, 0.3, 0.3]), "cut", 20.0),
    ] {
        for (turned, host, cutter) in [(false, beam.clone(), cutter.clone()), (true, tilted(&beam), tilted(cutter))] {
            // Planes do it only where the corners of the cap are stored bit for bit as those of
            // the walls. At a face that is not along an axis they seldom are, and the kernel does it.
            let kind = kind(&host, &cutter, 1.0);
            let either = expected == "either" || (turned && expected == "section");
            assert!(kind == expected || (either && ["cut", "section"].contains(&kind)), "{name}, turned {turned}: {kind}");
            let recorder = BooleanClippingProcessor::with_skip_small_cuts(true);
            let cut = match cut_off(&host, &cutter, 1.0) {
                Ok(left) => left,
                Err(convex) => settle(&recorder, host.clone(), vec![Small { cutter: cutter.clone(), convex }], 1.0),
            };
            assert_eq!(recorder.failure_mark(), 0, "{name}, turned {turned}: {:?}", recorder.take_failures());
            // The kernel moves every corner by up to half a step of its grid, and the planes
            // none: 0.2 litres over 13 m2 at most.
            let taken = (volume(&host) - volume(&cut)) * 1000.0;
            assert!((taken - litres).abs() < 0.3, "{name}, turned {turned}: {taken} litres and not {litres}");
            let full = (volume(&host) - volume(&minus(&host, &cutter))) * 1000.0;
            assert!((taken - full).abs() < 0.3, "{name}, turned {turned}: {taken} litres, by the kernel {full}");
        }
    }
}

/// A hole through one leg of a frame, and a cutter that severs a member without a plane
/// that would do it, go through. So do two halves of one.
#[test]
fn a_slender_member_is_never_left_severed() {
    let frame = |height: f64, leg: f64, gap: f64, width: f64| minus(
        &block([0.0; 3], [10.0, width, height]), &block([-1.0, leg, -1.0], [9.9, leg + gap, 1.0]));
    let of_the_reader = frame(0.89, 0.8, 0.05, 0.89);
    assert_eq!(kind(&of_the_reader, &block([4.0, -0.01, -0.01], [4.99, 0.81, 0.9]), 1.0), "cut");
    let small = frame(0.1, 0.1, 0.05, 0.25);
    assert_eq!(kind(&small, &block([4.0, -0.01, -0.01], [4.1, 0.11, 0.11]), 1.0), "cut", "one litre, one leg");
    assert_eq!(kind(&small, &block([4.0, -0.01, -0.01], [4.1, 0.05, 0.11]), 1.0), "left out", "half of the leg");

    let bar = block([0.0, -0.05, 0.0], [10.0, 0.05, 0.1]);
    let ring = |z: f64| [[4.96, 0.0, z], [5.0, -0.3, z], [5.04, 0.0, z], [5.0, 0.3, z]];
    let ([a, b, c, d], [e, f, g, h]) = (ring(-0.05), ring(0.15));
    let diamond = tris_to_mesh(&orient_outward(vec![
        [a, c, b], [a, d, c], [e, f, g], [e, g, h], [a, b, f], [a, f, e],
        [b, c, g], [b, g, f], [c, d, h], [c, h, g], [d, a, e], [d, e, h],
    ]));
    assert_eq!(kind(&bar, &diamond, 1.0), "cut");

    let half = |from: f64| {
        let cutter = block([4.0, from, -0.01], [4.1, from + 0.06, 0.11]);
        Small { convex: cut_off(&bar, &cutter, 1.0).unwrap_err(), cutter }
    };
    let to_cut = |held: &[Small]| Part::of(&bar, 1.0).to_cut(&bar, held);
    assert_eq!(to_cut(&[half(-0.06)]), [false]);
    assert_eq!(to_cut(&[half(-0.06), half(0.0)]), [true, true]);
}

/// Where the corners are a quarter of a metre apart, no plane is trusted.
#[test]
fn nothing_is_proven_far_from_the_origin() {
    let slab = block([1_000_000.0, 0.0, 0.0], [1_000_010.0, 1.0, 0.2]);
    assert_eq!(kind(&slab, &block([1_000_004.0, 0.15, 0.0], [1_000_004.5, 0.85, 0.2]), 1.0), "cut");
}

/// Millimetres, 300 m from the origin: two corners in one place may be stored a step of
/// 0.03 mm apart. A hole that is flush with the part is a hole all the same. Near the
/// origin the same gap is a skin that the file leaves standing.
#[test]
fn a_flush_hole_is_a_hole_far_from_the_origin() {
    let step = 0.031_25;
    for (from, expected) in [(0.0, "left out"), (300_000.0, "cut")] {
        let plate = block([from; 3], [from + 3000.0, from + 2000.0, from + 10.0]);
        let hole = block([from + 1000.0, from + 1000.0, from + step], [from + 1100.0, from + 1100.0, from + 10.0 - step]);
        assert_eq!(kind(&plate, &hole, 0.001), expected, "{from}");
    }
}

/// A cutter across a beam that ends just above its lower side, or reaches it. At 300 m the gap
/// is less than the corners can tell along the beam, but across it they are stored exactly. So
/// a hole does not open the beam in one place around the lower edge, and no section is cut off.
#[test]
fn a_strip_below_a_cutter_counts_wherever_the_beam_lies() {
    for at in [0.0, 300_000.0] {
        let beam = block([at, 0.0, 0.0], [at + 9000.0, 200.0, 500.0]);
        // Out of both sides of the beam, and flush with them.
        for beside in [10.0, 0.0] {
            let cutter = |low: f64, high: f64| block([at + 4000.0, -beside, low], [at + 4050.0, 200.0 + beside, high]);
            for (low, hole, section) in [
                (0.031_25, "cut", "cut"), (1.0 / 16_384.0, "cut", "cut"), (0.0, "left out", "section"), (-10.0, "left out", "section"),
            ] {
                let name = format!("from {low} mm, {beside} mm beside it, at {at}");
                assert_eq!(kind(&beam, &cutter(low, 100.0), 0.001), hole, "{name}");
                assert_eq!(kind(&beam, &cutter(low, 510.0), 0.001), section, "{name}, and out of the top");
                assert_eq!(cut_off(&beam, &cutter(low, 510.0), 0.001).is_ok(), section == "section", "{name}");
            }
        }
    }
}

/// Two recesses that share a face exactly, and together are small enough, stay filled.
#[test]
fn recesses_that_share_a_face_are_one_opening() {
    let beam = block([0.0; 3], [9000.0, 200.0, 500.0]);
    let held: Vec<Small> = [4000.0, 4030.1].map(|x| block([x, -10.0, 100.3], [x + 30.1, 120.7, 200.9])).into_iter()
        .map(|cutter| Small { convex: cut_off(&beam, &cutter, 0.001).unwrap_err(), cutter }).collect();
    assert_eq!(held[0].cutter.bounds().1.x, held[1].cutter.bounds().0.x);
    assert_eq!(Part::of(&beam, 0.001).to_cut(&beam, &held), [false, false]);
}

/// Small cuts are made as in full mode: the same corners and triangles in the same order.
#[test]
fn small_cuts_are_made_one_by_one_in_the_order_of_the_file() {
    // In millimetres, where every corner is on the grid of the kernel and stays.
    let wall = block([0.0; 3], [10_000.0, 200.0, 3000.0]);
    let niche = |x: f64, z: f64| block([x, 100.0, z], [x + 100.0, 300.0, z + 100.0]);
    // Two that overlap by half, two that share a face, and nineteen apart. Made in groups that
    // lie apart, they left three edges without a partner.
    let mut holes = vec![niche(1000.0, 1000.0), niche(1050.0, 1000.0), niche(2000.0, 1000.0), niche(2100.0, 1000.0)];
    holes.extend((0..19).map(|i| niche(300.0 + 500.0 * f64::from(i), 2000.0)));
    let expected = 6e9 - (1.5 + 2.0 + 19.0) * 1e6;
    let recorder = BooleanClippingProcessor::with_skip_small_cuts(true);
    let clipper = ClippingProcessor::with_unit_scale(0.001);
    let one_by_one = holes.iter().fold(wall.clone(), |host, hole| clipper.subtract_operand(&host, hole).into_mesh().unwrap());
    let held = holes.into_iter().map(|cutter| Small { cutter, convex: None }).collect();
    let cut = settle(&recorder, wall, held, 0.001);
    assert_eq!(recorder.failure_mark(), 0);
    assert_eq!((&cut.positions, &cut.indices), (&one_by_one.positions, &one_by_one.indices));
    assert!((volume(&cut) - expected).abs() < 10.0, "{} is not {expected}", volume(&cut));
    assert_eq!(unpaired_edges(&cut), 0);
}
