// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcFacetedBrepWithVoids` and `IfcAdvancedBrepWithVoids` are their Outer
//! shell minus their Voids, as an item and as the first operand of a boolean.
//! The voids were left out, so a 2 m cube with a 1 m cavity had 8 m3.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{orient_mesh_outward, GeometryRouter, Mesh};

type P = [f64; 3];

/// The box `lo`-`hi` as a closed shell `#first`, wound outward or `inward`,
/// its faces on planes when they are for an `advanced` brep.
fn shell(first: u32, lo: P, hi: P, inward: bool, advanced: bool) -> String {
    let mut out = String::new();
    let mut next = first;
    let mut add = |record: String| {
        next += 1;
        out.push_str(&format!("#{next}={record};\n"));
        format!("#{next}")
    };
    let corner = |i: usize| [0, 1, 2].map(|k| if i >> k & 1 == 0 { lo[k] } else { hi[k] });
    let triple = |p: P| format!("({:?},{:?},{:?})", p[0], p[1], p[2]);
    let points: Vec<String> = (0..8).map(|i| add(format!("IFCCARTESIANPOINT({})", triple(corner(i))))).collect();
    let vertices: Vec<String> = points.iter().map(|p| add(format!("IFCVERTEXPOINT({p})"))).collect();
    let mut faces = Vec::new();
    for (k, mut ring) in
        [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [1, 3, 7, 5], [3, 2, 6, 7], [2, 0, 4, 6]].into_iter().enumerate()
    {
        if inward {
            ring.reverse();
        }
        faces.push(if advanced {
            let edges: Vec<String> = (0..4)
                .map(|i| {
                    let (a, b) = (ring[i], ring[(i + 1) % 4]);
                    let line = add(format!("IFCPOLYLINE(({},{}))", points[a], points[b]));
                    let edge = add(format!("IFCEDGECURVE({},{},{line},.T.)", vertices[a], vertices[b]));
                    add(format!("IFCORIENTEDEDGE(*,*,{edge},.T.)"))
                })
                .collect();
            let ring_id = add(format!("IFCEDGELOOP(({}))", edges.join(",")));
            let bound = add(format!("IFCFACEOUTERBOUND({ring_id},.T.)"));
            let sign = if inward { -1.0 } else { 1.0 };
            let (axis, x): (P, P) = [
                ([0., 0., -sign], [1., 0., 0.]),
                ([0., 0., sign], [1., 0., 0.]),
                ([0., -sign, 0.], [1., 0., 0.]),
                ([sign, 0., 0.], [0., 1., 0.]),
                ([0., sign, 0.], [1., 0., 0.]),
                ([-sign, 0., 0.], [0., 1., 0.]),
            ][k];
            let (axis, x) = (add(format!("IFCDIRECTION({})", triple(axis))), add(format!("IFCDIRECTION({})", triple(x))));
            let place = add(format!("IFCAXIS2PLACEMENT3D({},{axis},{x})", points[ring[0]]));
            let plane = add(format!("IFCPLANE({place})"));
            add(format!("IFCADVANCEDFACE(({bound}),{plane},.T.)"))
        } else {
            let corners: Vec<&str> = ring.iter().map(|&i| points[i].as_str()).collect();
            let ring_id = add(format!("IFCPOLYLOOP(({}))", corners.join(",")));
            let bound = add(format!("IFCFACEOUTERBOUND({ring_id},.T.)"));
            add(format!("IFCFACE(({bound}))"))
        });
    }
    out.push_str(&format!("#{first}=IFCCLOSEDSHELL(({}));\n", faces.join(",")));
    out
}

/// Item `#id`, wound as it leaves the engine, and what was reported on the way.
fn mesh(data: &str, id: u32) -> (Mesh, usize) {
    let mut decoder = EntityDecoder::new(data);
    let entity = decoder.decode_by_id(id).expect("decode");
    let router = GeometryRouter::new();
    let mut mesh = router.process_representation_item(&entity, &mut decoder).expect("mesh");
    orient_mesh_outward(&mut mesh);
    (mesh, router.take_unsupported_items().len() + router.take_csg_failures().len())
}

fn assert_item(name: &str, data: &str, id: u32, expected: f64) -> Mesh {
    let (mesh, reported) = mesh(data, id);
    let found = mesh_volume(&mesh);
    assert!((found - expected).abs() < 1e-6, "{name}: {found}, expected {expected}");
    assert_eq!(reported, 0, "{name} reports nothing");
    mesh
}

const OUTER: (P, P) = ([-1., -1., 0.], [1., 1., 2.]);

#[test]
fn a_brep_with_voids_is_hollow_whichever_way_its_void_is_wound() {
    for advanced in [false, true] {
        let kind = if advanced { "IFCADVANCEDBREPWITHVOIDS" } else { "IFCFACETEDBREPWITHVOIDS" };
        for (outer_inward, void_inward) in [(false, false), (false, true), (true, false), (true, true)] {
            let outer = shell(1000, OUTER.0, OUTER.1, outer_inward, advanced);
            let void = shell(2000, [-0.5, -0.5, 0.5], [0.5, 0.5, 1.5], void_inward, advanced);
            let data = format!("{outer}{void}#9={kind}(#1000,(#2000));\n");
            let name = format!("{kind}, outer inward {outer_inward}, void inward {void_inward}");
            let mesh = assert_item(&name, &data, 9, 7.0);
            assert_eq!(mesh.indices.len() / 3, 24, "{name}: a free cavity adds its own twelve triangles");
        }
    }
}

/// Where the box of a void touches the outer shell or another void, the
/// boolean decides.
#[test]
fn voids_that_touch_are_subtracted_once() {
    let outer = shell(1000, OUTER.0, OUTER.1, false, false);
    let boxed = |first: u32, lo: P, hi: P| shell(first, lo, hi, false, false);
    for (name, voids, expected) in [
        ("two cavities", vec![([-0.75, -0.5, 0.5], [-0.25, 0.5, 1.5]), ([0.25, -0.5, 0.5], [0.75, 0.5, 1.5])], 7.0),
        ("overlapping", vec![([-0.5, -0.5, 0.5], [0.25, 0.5, 1.5]), ([-0.25, -0.5, 0.5], [0.5, 0.5, 1.5])], 7.0),
        ("open at the top", vec![([-0.5, -0.5, 1.], [0.5, 0.5, 3.])], 7.0),
        ("beside the solid", vec![([5., 5., 5.], [6., 6., 6.])], 8.0),
    ] {
        let mut data = outer.clone();
        let mut ids = Vec::new();
        for (k, (lo, hi)) in voids.into_iter().enumerate() {
            let id = 2000 + 1000 * k as u32;
            data += &boxed(id, lo, hi);
            ids.push(format!("#{id}"));
        }
        data += &format!("#9=IFCFACETEDBREPWITHVOIDS(#1000,({}));\n", ids.join(","));
        assert_item(name, &data, 9, expected);
    }
}

/// The first operand of a boolean is the same hollow solid as the item.
#[test]
fn a_boolean_keeps_the_cavity_of_its_base() {
    let outer = shell(1000, OUTER.0, OUTER.1, false, false);
    let void = shell(2000, [-0.5, -0.5, 0.5], [0.5, 0.5, 1.5], true, false);
    // Takes the half x > 0 with half of the cavity: 4 - 0.5 of 7.
    let cutter = shell(3000, [0., -2., -1.], [2., 2., 3.], false, false);
    let data = format!(
        "{outer}{void}{cutter}#9=IFCFACETEDBREPWITHVOIDS(#1000,(#2000));\n#8=IFCFACETEDBREP(#3000);\n\
         #7=IFCBOOLEANRESULT(.DIFFERENCE.,#9,#8);\n"
    );
    assert_item("half of the hollow cube", &data, 7, 3.5);
}

/// A void that does not read costs the cavity, not the element, and is counted.
#[test]
fn a_void_that_does_not_read_leaves_the_outer_shell_and_is_counted() {
    let outer = shell(1000, OUTER.0, OUTER.1, false, false);
    let data = format!("{outer}#9=IFCFACETEDBREPWITHVOIDS(#1000,(#2000));\n");
    let (mesh, reported) = mesh(&data, 9);
    assert!((mesh_volume(&mesh) - 8.0).abs() < 1e-6);
    assert_eq!(reported, 1);
}
