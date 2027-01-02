// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcSectionedSolidHorizontal` whose cross-fall changes between stations.
//!
//! The wall quads are then twisted, and a quad's two diagonals lie on opposite
//! sides of the ruled surface. Split along one of them, the top of a slab
//! sagged and its bottom bulged up, by a quarter of the rise each. A slab
//! thinner than half its rise crossed itself, and it was closed and enclosed
//! width x length x rise / 6 too little. `Viadotto_Acerno.ifc` course #193378
//! enclosed 7.792 m3 where its ruled surfaces enclose 10.643.
//!
//! The other pairing of diagonals is no cure: it is exact for that slab, and
//! wrong for one whose top and bottom turn opposite ways, where the first is
//! exact. Both are covered here, against the ruled volume in closed form.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use ifc_lite_testkit::mesh::{open_edges, signed_volume, Key};
use ifc_lite_testkit::step::step_file;

type Ring = [[f64; 2]; 4];

/// The loft, without the zero-area cap triangles that a polyline's repeated
/// closing point leaves in an item mesh (elements ship without them).
fn mesh_of(ifc: &str, id: u32) -> Mesh {
    let mut decoder = EntityDecoder::with_index(ifc, build_entity_index(ifc));
    let entity = decoder.decode_by_id(id).expect("decode");
    let mut mesh = GeometryRouter::new().process_representation_item(&entity, &mut decoder).expect("loft");
    let corner = |i: u32| &mesh.positions[i as usize * 3..][..3];
    let solid = |t: &&[u32]| corner(t[0]) != corner(t[1]) && corner(t[1]) != corner(t[2]) && corner(t[2]) != corner(t[0]);
    mesh.indices = mesh.indices.chunks_exact(3).filter(solid).flatten().copied().collect();
    mesh
}

/// A 1 m sweep along +Y from section `a` to section `b`. The IFC4x3 linear
/// placement puts the profile left of travel, a proper frame; the IFC4x1
/// distance expression (`mirrored`) puts it right of travel.
fn sweep(a: Ring, b: Ring, mirrored: bool) -> Mesh {
    let mut lines: Vec<String> = [
        "#1=IFCCARTESIANPOINT((0.,0.,0.));",
        "#2=IFCCARTESIANPOINT((0.,1.,0.));",
        "#3=IFCPOLYLINE((#1,#2));",
        "#4=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#3);",
        "#5=IFCAXIS2PLACEMENTLINEAR(#4,$,$);",
        "#6=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(1.),$,$,$,#3);",
        "#7=IFCAXIS2PLACEMENTLINEAR(#6,$,$);",
        "#8=IFCDISTANCEEXPRESSION(0.,0.,0.,0.,.T.);",
        "#9=IFCDISTANCEEXPRESSION(1.,0.,0.,0.,.T.);",
    ]
    .map(String::from)
    .to_vec();
    for (id, ring) in [(10, a), (20, b)] {
        for (i, [x, y]) in ring.iter().enumerate() {
            lines.push(format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));", id + i));
        }
        lines.push(format!("#{}=IFCPOLYLINE((#{id},#{},#{},#{},#{id}));", id + 4, id + 1, id + 2, id + 3));
        lines.push(format!("#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});", id + 5, id + 4));
    }
    let positions = if mirrored { "#8,#9" } else { "#5,#7" };
    lines.push(format!("#30=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#15,#25),({positions}));"));
    mesh_of(&step_file("IFC4X3_ADD2", &lines), 30)
}

/// Lengths of the pieces a line along `axis` cuts out of the mesh, by the
/// surface crossings in order. Panics unless the crossings go in and out by
/// turns, which they do not where the surface passes through itself.
fn chords(mesh: &Mesh, axis: usize, at: [f64; 2]) -> Vec<f64> {
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    let mut hits: Vec<(f64, bool)> = Vec::new();
    for t in mesh.indices.chunks_exact(3) {
        let p = [t[0], t[1], t[2]].map(|i| [0, 1, 2].map(|k| mesh.positions[i as usize * 3 + k] as f64));
        let side = |a: [f64; 3], b: [f64; 3]| (b[u] - a[u]) * (at[1] - a[v]) - (b[v] - a[v]) * (at[0] - a[u]);
        let w = [side(p[1], p[2]), side(p[2], p[0]), side(p[0], p[1])];
        let inside = w.iter().all(|&x| x > 0.0) || w.iter().all(|&x| x < 0.0);
        if inside {
            let area: f64 = w.iter().sum();
            let height = (0..3).map(|k| w[k] * p[k][axis]).sum::<f64>() / area;
            hits.push((height, area < 0.0)); // facing down the line: entering
        }
    }
    hits.sort_by(|a, b| a.0.total_cmp(&b.0));
    hits.chunks(2)
        .map(|pair| {
            assert!(pair.len() == 2 && pair[0].1 && !pair[1].1, "surface crosses itself at {at:?}: {hits:?}");
            pair[1].0 - pair[0].0
        })
        .collect()
}

/// The same solid for either frame, either winding and any first vertex.
fn authored_every_way(a: Ring, b: Ring, check: impl Fn(&Mesh, &str)) {
    for mirrored in [false, true] {
        for reversed in [false, true] {
            for start in 0..4 {
                let author = |mut ring: Ring| {
                    if reversed {
                        ring.reverse();
                    }
                    ring.rotate_left(start);
                    ring
                };
                let mesh = sweep(author(a), author(b), mirrored);
                let what = format!("mirrored {mirrored}, reversed {reversed}, start {start}");
                assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0, "{what}: open");
                check(&mesh, &what);
            }
        }
    }
}

#[test]
fn a_slab_keeps_its_thickness_where_the_cross_fall_changes() {
    // 1 m wide, 0.1 m thick, and the far end rises or falls 0.5 m. Every
    // section is a parallelogram of 0.1 m2, so 0.1 m3 is exact.
    for rise in [0.5, -0.5] {
        let flat = [[0., 0.], [1., 0.], [1., 0.1], [0., 0.1]];
        let tilted = [[0., 0.], [1., rise], [1., rise + 0.1], [0., 0.1]];
        for (a, b) in [(flat, tilted), (tilted, flat)] {
            authored_every_way(a, b, |mesh, what| {
                let volume = signed_volume(&mesh.positions, &mesh.indices);
                assert!((volume - 0.1).abs() < 1e-6, "{what}: rise {rise} encloses {volume}");
                let x_sign = if mesh.positions.chunks_exact(3).any(|p| p[0] < -0.5) { -1.0 } else { 1.0 };
                for i in 0..81 {
                    let at = [x_sign * (0.0531 + 0.11 * (i / 9) as f64), 0.0617 + 0.107 * (i % 9) as f64];
                    let pieces = chords(mesh, 2, at);
                    assert!(pieces.len() == 1 && (pieces[0] - 0.1).abs() < 1e-6, "{what}: {pieces:?} at {at:?}");
                }
            });
        }
    }
}

#[test]
fn a_solid_whose_opposite_faces_turn_opposite_ways_encloses_its_ruled_volume() {
    let slab = [[0., 0.], [1., 0.], [1., 0.1], [0., 0.1]];
    let square = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    // The section's area is quadratic along the sweep, so Simpson's rule on
    // its two ends and its middle is the ruled volume exactly.
    for (what, a, b, ruled) in [
        // 0.1 thick, and one edge grows to 0.6: (0.1 + 4 * 0.225 + 0.35) / 6.
        ("a slab that thickens up and down", slab, [[0., 0.], [1., -0.25], [1., 0.35], [0., 0.1]], 0.225),
        // One side narrows from 1 to 0.6: (1 + 4 * 0.9 + 0.8) / 6.
        ("a block that narrows at the top", square, [[0., 0.], [1., 0.], [0.8, 1.], [0.2, 1.]], 0.9),
        ("a block that narrows at the bottom", square, [[0.2, 0.], [0.8, 0.], [1., 1.], [0., 1.]], 0.9),
    ] {
        for (a, b) in [(a, b), (b, a)] {
            authored_every_way(a, b, |mesh, way| {
                let volume = signed_volume(&mesh.positions, &mesh.indices);
                assert!((volume - ruled).abs() < 1e-6, "{what}, {way}: {volume}, ruled {ruled}");
            });
        }
    }
}

#[test]
fn an_upright_tapered_web_keeps_its_thickness_where_its_lean_changes() {
    // 1 m high, 0.1 m thick at the foot and 0.08 at the top, upright at one
    // end and leaning 0.5 m at the other.
    let upright = [[0., 0.], [0.1, 0.], [0.09, 1.], [0.01, 1.]];
    let leaning = [[0., 0.], [0.1, 0.], [0.59, 1.], [0.51, 1.]];
    for (a, b) in [(upright, leaning), (leaning, upright)] {
        authored_every_way(a, b, |mesh, what| {
            let volume = signed_volume(&mesh.positions, &mesh.indices);
            assert!((volume - 0.09).abs() < 1e-6, "{what}: encloses {volume}");
            for i in 0..81 {
                let (y, z) = (0.0617 + 0.107 * (i / 9) as f64, 0.0531 + 0.11 * (i % 9) as f64);
                let pieces = chords(mesh, 0, [y, z]);
                let thickness = 0.1 - 0.02 * z;
                assert!(
                    pieces.len() == 1 && (pieces[0] - thickness).abs() < 1e-6,
                    "{what}: {pieces:?} at y {y}, z {z}"
                );
            }
        });
    }
}

#[test]
fn viadotto_courses_and_slabs_enclose_their_ruled_volume() {
    let source = ifc_lite_testkit::fixture_text_or_skip!("buildingsmart/Viadotto_Acerno.ifc");
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let router = GeometryRouter::new();
    // The ruled volume along the plan curve itself, integrated from the file
    // by a separate program (16-point Gauss). The last four are deck slabs of
    // 100 m2 and more, 200 m from the origin, where the f32 vertices are good
    // to about 1e-3 m3.
    for (id, before, ruled, tolerance) in [
        (193378, 7.7924, 10.6449, 1e-3),
        (193508, 7.6364, 10.5786, 1e-3),
        (160548, 98.1109, 95.1437, 5e-3),
        (160744, 95.0317, 96.5107, 5e-3),
        (160884, 94.9334, 96.4724, 5e-3),
        (161024, 99.3804, 96.4682, 5e-3),
    ] {
        let element = decoder.decode_by_id(id).expect("decode element");
        let mesh = router.process_element(&element, &mut decoder).expect("mesh element");
        assert_eq!(open_edges(&mesh.positions, &mesh.indices, Key::Bits), 0, "#{id}: open");
        let volume = signed_volume(&mesh.positions, &mesh.indices);
        assert!((volume - ruled).abs() < tolerance, "#{id}: {volume}, ruled {ruled}, was {before}");
    }
}
