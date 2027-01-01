// SPDX-License-Identifier: MPL-2.0
//! A small hole is never taken for a recess, however the part lies and whatever shape it
//! has, and in which order the cuts are written makes no difference (#16101).
use super::*;
use crate::kernel::arrangement::box_mesh;
use crate::kernel::mesh_bridge::{orient_outward, snap, tris_to_mesh};
use crate::kernel::retriangulate::projection_axis;
use crate::mesh_check::{unpaired_edges, ClosureVerdict};
use std::io::Write;

/// On the grid of the kernel, which puts every corner there that it is given. In metres a wall
/// of 0.2 is 0.003 mm thinner after any cut, so 10 x 3 m of it would lose 0.09 litres more
/// than the cutter takes. In millimetres, far finer, it changes nothing.
fn block(min: V, max: V) -> Mesh {
    tris_to_mesh(&box_mesh(min.map(snap), max.map(snap)))
}

fn minus(host: &Mesh, cutters: &[&Mesh], scale: f64) -> Mesh {
    let clipper = ClippingProcessor::with_unit_scale(scale);
    let cut = cutters.iter().fold(host.clone(), |host, cutter| clipper.subtract_operand(&host, cutter).into_mesh().unwrap());
    assert!(clipper.take_failures().is_empty());
    cut
}

fn litres(mesh: &Mesh, scale: f64) -> f64 {
    signed_volume_about(mesh, &volume_reference(mesh)) * scale.powi(3) * 1000.0
}

/// A chain of differences as fast loading makes it.
fn fast(mut host: Mesh, cutters: &[&Mesh], scale: f64) -> Mesh {
    let recorder = BooleanClippingProcessor::with_skip_small_cuts(true);
    let mut held = Vec::new();
    for &cutter in cutters {
        if !cutter_below_skip_ratio(sides(&host.bounds()), sides(&cutter.bounds())) {
            host = minus(&host, &[cutter], scale);
            continue;
        }
        match cut_off(&host, cutter, scale) {
            Ok(left) => host = left,
            Err(convex) => held.push(Small { cutter: cutter.clone(), convex }),
        }
    }
    let host = settle(&recorder, host, held, scale);
    assert_eq!(recorder.failure_mark(), 0);
    host
}

/// The litres that fast loading leaves filled. Its mesh is closed as the kernel's own audit has
/// it, which lets two faces divide the edge between them differently. But it has no more edges
/// without a partner than the same part with every cut made one by one, as without fast loading.
fn filled(name: &str, host: &Mesh, cutters: &[&Mesh], scale: f64) -> f64 {
    let (mesh, full) = (fast(host.clone(), cutters, scale), minus(host, cutters, scale));
    let edges = [&mesh, &full].map(unpaired_edges);
    for (way, mesh, edges) in [("fast", &mesh, edges[0]), ("full", &full, edges[1])] {
        if !strict_closed_mesh(mesh) {
            // Not by `eprintln`, which the log shows only for a test that fails.
            let flat = (0..mesh.triangle_count()).filter(|&t| projection_axis(&triangle(mesh, t)).is_none()).count();
            writeln!(std::io::stderr(), "not strictly closed: {name}, {way}: {edges} edges without a partner, {flat} triangles without area").unwrap();
        }
    }
    let closed = ClosureVerdict::for_mesh_in_units(&mesh, scale).closed_enough_to_emit();
    assert!(closed && edges[0] <= edges[1], "{name}: closed {closed}, {} edges without a partner, {} with every cut made", edges[0], edges[1]);
    litres(&mesh, scale) - litres(&full, scale)
}

/// One way for a part to lie: its name, where a corner goes, whether that mirrors the
/// part, and the metres of a unit.
type Version = (&'static str, fn(V) -> V, bool, f64);

const VERSIONS: [Version; 7] = [
    ("as it is", |p| p, false, 1.0),
    ("on its side", |[x, y, z]| [y, z, x], false, 1.0),
    ("on its end", |[x, y, z]| [z, x, y], false, 1.0),
    ("mirrored", |[x, y, z]| [-x, y, z], true, 1.0),
    ("turned", |[x, y, z]| {
        let (x, y) = (0.8 * x - 0.6 * y, 0.6 * x + 0.8 * y);
        [x, 0.8 * y - 0.6 * z, 0.6 * y + 0.8 * z]
    }, false, 1.0),
    ("in millimetres", |p| p.map(|v| v * 1000.0), false, 0.001),
    ("in millimetres, 300 m away", |p| p.map(|v| v * 1000.0 + 300_000.0), false, 0.001),
];

fn placed(mesh: &Mesh, (_, place, mirrored, _): Version) -> Mesh {
    let mut placed = mesh.clone();
    placed.plane_tags = None;
    for p in placed.positions.as_chunks_mut::<3>().0 {
        *p = place(p.map(f64::from)).map(|v| snap(v) as f32);
    }
    if mirrored {
        placed.indices.as_chunks_mut::<3>().0.iter_mut().for_each(|t| t.swap(1, 2));
    }
    placed
}

/// Whether anything of `cutters` stays filled in `host`, in every version. Both orders have
/// to agree. The smallest recess here takes 0.12 litres.
fn in_every_version(name: &str, host: &Mesh, cutters: &[&Mesh]) -> Vec<bool> {
    VERSIONS.iter().map(|&version| {
        let scale = version.3;
        let host = placed(host, version);
        let mut cutters: Vec<Mesh> = cutters.iter().map(|cutter| placed(cutter, version)).collect();
        let [first, second] = [(); 2].map(|()| {
            let filled = filled(&format!("{name}, {}", version.0), &host, &cutters.iter().collect::<Vec<_>>(), scale);
            cutters.reverse();
            filled
        });
        assert!((first - second).abs() < 0.05, "{name}, {}: {first} or {second} litres", version.0);
        first > 0.05
    }).collect()
}

fn wall() -> Mesh {
    block([0.0; 3], [10.0, 0.2, 3.0])
}

/// Two walls in one body, at a right angle and 0.2 m thick.
fn corner_wall() -> Mesh {
    minus(&block([0.0; 3], [6.0, 6.0, 3.0]), &[&block([0.2, 0.2, -1.0], [7.0, 7.0, 4.0])], 1.0)
}

/// A deck of 0.1 m with three ribs of 0.5 m.
fn ribbed_slab() -> Mesh {
    minus(&block([0.0; 3], [6.0, 6.0, 0.5]), &[
        &block([0.3, -1.0, 0.1], [2.8, 7.0, 1.0]), &block([3.2, -1.0, 0.1], [5.7, 7.0, 1.0]),
    ], 1.0)
}

/// A bar of 20 x 20 mm and 360 mm through `at`, half way between two axes.
fn slanted(at: V, [a, b]: [usize; 2]) -> Mesh {
    let mut bar = block([-0.18, -0.01, -0.01], [0.18, 0.01, 0.01]);
    for p in bar.positions.as_chunks_mut::<3>().0 {
        let [x, y, z] = p.map(f64::from);
        let mut turned = at;
        let half = std::f64::consts::FRAC_1_SQRT_2;
        turned[a] += half * (x - z);
        turned[b] += half * (x + z);
        turned[3 - a - b] += y;
        *p = turned.map(|v| v as f32);
    }
    // Swapping two axes turns the bar inside out.
    tris_to_mesh(&orient_outward((0..bar.triangle_count()).map(|t| triangle(&bar, t)).collect()))
}

/// Every triangle in four, with the same planes.
fn finer(mesh: &Mesh) -> Mesh {
    let half = |p: V, q: V| [0, 1, 2].map(|k| (p[k] + q[k]) / 2.0);
    tris_to_mesh(&(0..mesh.triangle_count()).flat_map(|t| {
        let [a, b, c] = triangle(mesh, t);
        let (d, e, f) = (half(a, b), half(b, c), half(c, a));
        [[a, d, f], [d, b, e], [f, e, c], [d, e, f]]
    }).collect::<Vec<_>>())
}

#[test]
fn a_small_hole_is_cut_wherever_it_goes_through() {
    let hole = |y: [f64; 2]| block([3.0, y[0], 1.0], [3.05, y[1], 1.05]);
    let out_of_the_end = slanted([0.075, 0.1, 2.925], [0, 2]);
    for (name, host, cutters) in [
        ("through a wall", wall(), vec![hole([-0.1, 0.3])]),
        ("through a wall, flush with it", wall(), vec![hole([0.0, 0.2])]),
        ("through one leg of a corner", corner_wall(), vec![hole([-0.1, 0.3])]),
        ("through the deck of a ribbed slab", ribbed_slab(), vec![block([1.0, 1.0, -0.1], [1.05, 1.05, 0.2])]),
        ("into the back of a pocket", wall(), vec![block([2.8, 0.1, 0.8], [3.3, 0.3, 1.3]), hole([-0.1, 0.1])]),
        ("into a wall that is made thinner", wall(), vec![block([-1.0, 0.1, -1.0], [11.0, 0.3, 4.0]), hole([-0.1, 0.1])]),
        ("from both sides to the middle", wall(), vec![hole([-0.1, 0.1]), hole([0.1, 0.3])]),
        ("from both sides, past each other", wall(), vec![hole([-0.1, 0.12]), hole([0.08, 0.3])]),
        ("through a wall at a slant", wall(), vec![slanted([3.0, 0.1, 1.0], [0, 1])]),
        ("from the top of a wall out of its end", wall(), vec![finer(&finer(&out_of_the_end))]),
        ("the same, with 12 triangles", wall(), vec![out_of_the_end]),
        ("a notch across the top edge", wall(), vec![block([3.0, -0.1, 2.97], [3.05, 0.3, 3.1])]),
    ] {
        let cutters: Vec<&Mesh> = cutters.iter().collect();
        assert_eq!(in_every_version(name, &host, &cutters), [false; 7], "{name}");
    }
}

/// A turned recess has a larger box, so it may count as more than a litre and be cut.
#[test]
fn a_recess_stays_filled() {
    for (name, host, cutter) in [
        ("in the middle of a wall", wall(), block([3.0, 0.1, 1.0], [3.05, 0.25, 1.05])),
        ("in its top edge", wall(), block([3.0, 0.1, 2.95], [3.05, 0.25, 3.05])),
        ("in its corner", wall(), block([-0.05, 0.1, 2.95], [0.05, 0.25, 3.05])),
        ("in one leg of a corner", corner_wall(), block([3.0, -0.05, 1.0], [3.05, 0.1, 1.05])),
        ("in a rib of a slab", ribbed_slab(), block([2.9, 1.0, 0.45], [2.95, 1.05, 0.55])),
        ("closed on all sides", wall(), block([3.0, 0.07, 1.0], [3.05, 0.13, 1.05])),
    ] {
        let filled = in_every_version(name, &host, &[&cutter]);
        for (version, filled) in VERSIONS.iter().zip(filled).filter(|(version, _)| version.0 != "turned") {
            assert!(filled, "{name}, {}", version.0);
        }
    }
}

/// Each takes less than a litre. Side by side they are one recess of more.
#[test]
fn recesses_that_meet_count_as_one() {
    let recess = |x: f64| block([x, 0.1, 1.0], [x + 0.09, 0.25, 1.09]);
    let apart = filled("apart", &wall(), &[&recess(3.0), &recess(3.1)], 1.0);
    assert!((apart - 1.62).abs() < 0.001, "{apart}");
    let side_by_side = filled("side by side", &wall(), &[&recess(3.0), &recess(3.09)], 1.0);
    assert!(side_by_side.abs() < 0.001, "{side_by_side}");
}

/// A wall of 3 m that is trimmed to 0.8 m becomes a slender part. Before and after the
/// trim a niche of 12 litres is too large to stay filled.
#[test]
fn a_trim_before_or_after_a_niche_makes_no_difference() {
    let (trim, niche) = (block([-1.0, -1.0, 0.8], [11.0, 1.0, 4.0]), block([3.0, 0.1, 0.2], [3.4, 0.3, 0.5]));
    for cutters in [[&trim, &niche], [&niche, &trim]] {
        assert!(filled("a trim and a niche", &wall(), &cutters, 1.0).abs() < 0.001);
    }
}

/// A hole in a part that is cut away later takes nothing, and is no failure.
#[test]
fn a_hole_in_what_is_cut_away_later_is_dropped() {
    let (hole, trim) = (block([0.2, -0.1, 1.0], [0.3, 0.3, 1.1]), block([-1.0, -1.0, -1.0], [2.0, 1.0, 4.0]));
    for cutters in [[&hole, &trim], [&trim, &hole]] {
        let expected = litres(&minus(&wall(), &[&trim], 1.0), 1.0);
        assert!((expected - 4800.0).abs() < 0.1, "{expected}");
        let left = litres(&fast(wall(), &cutters, 1.0), 1.0);
        assert!((left - expected).abs() < 0.001, "{left} is not {expected}");
    }
}

/// Which side of the triangles is the outside does not matter.
#[test]
fn a_part_that_is_inside_out_is_judged_alike() {
    let mut host = corner_wall();
    for _ in 0..2 {
        let judge = |y: f64| {
            let cutter = block([3.0, -0.05, 1.0], [3.05, y, 1.05]);
            let convex = cut_off(&host, &cutter, 1.0).unwrap_err();
            Part::of(&host, 1.0).to_cut(&host, &[Small { cutter, convex }])
        };
        assert_eq!([judge(0.1), judge(0.3)], [[false], [true]]);
        host.indices.as_chunks_mut::<3>().0.iter_mut().for_each(|t| t.swap(1, 2));
    }
}
