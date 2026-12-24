// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Closed faceted B-rep solids whose holed faces have hole corners collinear
//! with outer corners must stay watertight (#14343).

use std::collections::HashMap;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};

type P = [f64; 3];

/// Edges, by the exact coordinates of their ends, that are not walked once in
/// each direction.
fn open_edges(mesh: &Mesh) -> usize {
    let key = |i: u32| [0, 1, 2].map(|axis| (mesh.positions[i as usize * 3 + axis] + 0.0).to_bits());
    let mut walks: HashMap<_, [usize; 2]> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (key(a), key(b));
            let (edge, way) = if a <= b { ((a, b), 0) } else { ((b, a), 1) };
            walks.entry(edge).or_default()[way] += 1;
        }
    }
    walks.values().filter(|&&ways| ways != [1, 1]).count()
}

fn volume(mesh: &Mesh) -> f64 {
    let at = |i: u32| [0, 1, 2].map(|axis| f64::from(mesh.positions[i as usize * 3 + axis]));
    let six = mesh.indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [at(t[0]), at(t[1]), at(t[2])];
        a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0])
    });
    six.sum::<f64>() / 6.0
}

struct StepBuilder {
    data: String,
    next: usize,
}

impl StepBuilder {
    fn new() -> Self {
        Self {
            data: String::new(),
            next: 100,
        }
    }

    fn add(&mut self, record: String) -> String {
        self.next += 1;
        self.data.push_str(&format!("#{}={record};\n", self.next));
        format!("#{}", self.next)
    }

    fn add_loop(&mut self, pts: &[P]) -> String {
        let ids: Vec<String> = pts
            .iter()
            .map(|&[x, y, z]| self.add(format!("IFCCARTESIANPOINT(({x:?},{y:?},{z:?}))")))
            .collect();
        self.add(format!("IFCPOLYLOOP(({}))", ids.join(",")))
    }
}

/// Closed 3D H-frame `IfcFacetedBrep` with a rectangular through-hole aligned
/// to the inner leg faces: must leave `GeometryRouter` watertight with exact
/// volume and triangle count.
#[test]
fn closed_h_frame_brep_with_aligned_hole_stays_watertight() {
    let outer_xz: [[f64; 2]; 12] = [
        [0.00, 0.65],
        [0.05, 0.65],
        [0.05, 0.28],
        [0.30, 0.28],
        [0.30, 0.65],
        [0.35, 0.65],
        [0.35, 0.00],
        [0.30, 0.00],
        [0.30, 0.20],
        [0.05, 0.20],
        [0.05, 0.00],
        [0.00, 0.00],
    ];
    let hole_xz: [[f64; 2]; 4] = [
        [0.30, 0.23],
        [0.30, 0.25],
        [0.05, 0.25],
        [0.05, 0.23],
    ];
    let thickness = 0.04;

    let mut step = StepBuilder::new();
    let mut face_ids = Vec::new();

    // Front face (y = thickness, normal +Y) with hole
    let front_outer: Vec<P> = outer_xz.iter().map(|&[x, z]| [x, thickness, z]).collect();
    let front_hole: Vec<P> = hole_xz.iter().map(|&[x, z]| [x, thickness, z]).collect();
    let fo_loop = step.add_loop(&front_outer);
    let fh_loop = step.add_loop(&front_hole);
    let fo = step.add(format!("IFCFACEOUTERBOUND({fo_loop},.T.)"));
    let fh = step.add(format!("IFCFACEBOUND({fh_loop},.T.)"));
    face_ids.push(step.add(format!("IFCFACE(({fo},{fh}))")));

    // Back face (y = 0, normal -Y) with hole (reversed loops)
    let back_outer: Vec<P> = outer_xz.iter().rev().map(|&[x, z]| [x, 0.0, z]).collect();
    let back_hole: Vec<P> = hole_xz.iter().rev().map(|&[x, z]| [x, 0.0, z]).collect();
    let bo_loop = step.add_loop(&back_outer);
    let bh_loop = step.add_loop(&back_hole);
    let bo = step.add(format!("IFCFACEOUTERBOUND({bo_loop},.T.)"));
    let bh = step.add(format!("IFCFACEBOUND({bh_loop},.T.)"));
    face_ids.push(step.add(format!("IFCFACE(({bo},{bh}))")));

    // Side quads around outer ring and hole ring
    for ring in [outer_xz.as_slice(), hole_xz.as_slice()] {
        let n = ring.len();
        for i in 0..n {
            let [x0, z0] = ring[i];
            let [x1, z1] = ring[(i + 1) % n];
            let quad = [[x0, 0.0, z0], [x1, 0.0, z1], [x1, thickness, z1], [x0, thickness, z0]];
            let q_loop = step.add_loop(&quad);
            let bound = step.add(format!("IFCFACEOUTERBOUND({q_loop},.T.)"));
            face_ids.push(step.add(format!("IFCFACE(({bound}))")));
        }
    }

    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCBUILDINGELEMENTPROXY('1',$,$,$,$,$,#2,$,$);\n\
         #2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));\n#3=IFCSHAPEREPRESENTATION($,'Body','Brep',(#10));\n\
         #10=IFCFACETEDBREP(#11);\n#11=IFCCLOSEDSHELL(({}));\n{}ENDSEC;\nEND-ISO-10303-21;\n",
        face_ids.join(","),
        step.data,
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let element = decoder.decode_by_id(1).expect("decode");
    let mesh = GeometryRouter::new().process_element(&element, &mut decoder).expect("mesh");

    // 2 holed faces * 16 tris + 16 side quads * 2 tris = 64 tris
    assert_eq!(open_edges(&mesh), 0, "extruded H-frame with aligned hole must be closed");
    assert_eq!(mesh.indices.len() / 3, 64, "must keep every triangle");
    let expected_vol = (2.0 * 0.05 * 0.65 + 0.25 * 0.08 - 0.25 * 0.02) * thickness;
    let found_vol = volume(&mesh);
    assert!(
        (found_vol - expected_vol).abs() <= 1e-4 * expected_vol,
        "volume {found_vol} != expected {expected_vol}"
    );
}

/// The seven furniture products in `tested_sample_project.ifc` that share
/// `IfcFurnitureType #7758` (`M_Table-Dining Round w Chairs`, including holed
/// face `#6868` in closed shell `#7724`): all seven must close with 356
/// triangles and exact volume.
#[test]
fn tested_sample_project_seven_furniture_products_close() {
    let Some(content) = ifc_lite_testkit::fixture_text("ara3d/tested_sample_project.ifc") else {
        return;
    };
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let router = GeometryRouter::with_units(&content, &mut decoder);
    let expected_volume = 0.038_119_46_f64;

    for id in [7792u32, 18859, 18959, 19059, 19159, 19259, 19359] {
        let element = decoder.decode_by_id(id).expect("decode furnishing element");
        let mesh = router.process_element(&element, &mut decoder).expect("mesh furnishing element");
        assert_eq!(open_edges(&mesh), 0, "product #{id} must have 0 open edges");
        assert_eq!(mesh.indices.len() / 3, 356, "product #{id} must have 356 triangles");
        let found = volume(&mesh);
        assert!(
            (found - expected_volume).abs() <= 1e-4 * expected_volume,
            "product #{id} volume {found} != expected {expected_volume}"
        );
    }
}

/// #14343 review (Astra 1 finding 2): a closed `IfcFacetedBrep` whose +Z top
/// splits into a holed left face and a hole-free 5-corner right face sharing
/// a straight midpoint `(10, 5, 1)` along `x = 10` must stay watertight under
/// `IndexOnly` hygiene (no T-junction opened along the shared seam).
#[test]
fn holed_face_straight_midpoint_matches_hole_free_brep_neighbour() {
    let mut step = StepBuilder::new();
    let mut face_ids = Vec::new();
    let add_face = |step: &mut StepBuilder, outer: &[P], holes: &[&[P]]| -> String {
        let ol = step.add_loop(outer);
        let ob = step.add(format!("IFCFACEOUTERBOUND({ol},.T.)"));
        let mut bounds = vec![ob];
        for h in holes {
            let hl = step.add_loop(h);
            bounds.push(step.add(format!("IFCFACEBOUND({hl},.T.)")));
        }
        step.add(format!("IFCFACE(({}))", bounds.join(",")))
    };

    // Left top (+Z, z=1) with 2x2 through-hole and straight midpoint (10,5,1).
    let left_top = [
        [10.0, 10.0, 1.0],
        [0.0, 10.0, 1.0],
        [0.0, 0.0, 1.0],
        [10.0, 0.0, 1.0],
        [10.0, 5.0, 1.0],
    ];
    let top_hole = [
        [4.0, 4.0, 1.0],
        [4.0, 6.0, 1.0],
        [6.0, 6.0, 1.0],
        [6.0, 4.0, 1.0],
    ];
    face_ids.push(add_face(&mut step, &left_top, &[&top_hole]));

    // Right top (+Z, z=1), hole-free 5-corner face sharing (10,5,1).
    let right_top = [
        [10.0, 0.0, 1.0],
        [20.0, 0.0, 1.0],
        [20.0, 10.0, 1.0],
        [10.0, 10.0, 1.0],
        [10.0, 5.0, 1.0],
    ];
    face_ids.push(add_face(&mut step, &right_top, &[]));

    // Bottom faces (-Z, z=0), left with matching hole and right quad.
    let left_bot = [
        [0.0, 0.0, 0.0],
        [0.0, 10.0, 0.0],
        [10.0, 10.0, 0.0],
        [10.0, 0.0, 0.0],
    ];
    let bot_hole = [
        [4.0, 4.0, 0.0],
        [6.0, 4.0, 0.0],
        [6.0, 6.0, 0.0],
        [4.0, 6.0, 0.0],
    ];
    face_ids.push(add_face(&mut step, &left_bot, &[&bot_hole]));
    let right_bot = [
        [10.0, 0.0, 0.0],
        [10.0, 10.0, 0.0],
        [20.0, 10.0, 0.0],
        [20.0, 0.0, 0.0],
    ];
    face_ids.push(add_face(&mut step, &right_bot, &[]));

    // Outer perimeter side quads (6 quads, normals outward).
    let outer_ring = [
        [0.0, 0.0],
        [10.0, 0.0],
        [20.0, 0.0],
        [20.0, 10.0],
        [10.0, 10.0],
        [0.0, 10.0],
    ];
    for i in 0..outer_ring.len() {
        let [x0, y0] = outer_ring[i];
        let [x1, y1] = outer_ring[(i + 1) % outer_ring.len()];
        let quad = [[x0, y0, 0.0], [x1, y1, 0.0], [x1, y1, 1.0], [x0, y0, 1.0]];
        face_ids.push(add_face(&mut step, &quad, &[]));
    }

    // Through-hole side quads (4 quads, normals pointing into hole).
    let hole_ring = [[4.0, 4.0], [4.0, 6.0], [6.0, 6.0], [6.0, 4.0]];
    for i in 0..hole_ring.len() {
        let [x0, y0] = hole_ring[i];
        let [x1, y1] = hole_ring[(i + 1) % hole_ring.len()];
        let quad = [[x0, y0, 0.0], [x1, y1, 0.0], [x1, y1, 1.0], [x0, y0, 1.0]];
        face_ids.push(add_face(&mut step, &quad, &[]));
    }

    let content = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCBUILDINGELEMENTPROXY('1',$,$,$,$,$,#2,$,$);\n\
         #2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));\n#3=IFCSHAPEREPRESENTATION($,'Body','Brep',(#10));\n\
         #10=IFCFACETEDBREP(#11);\n#11=IFCCLOSEDSHELL(({}));\n{}ENDSEC;\nEND-ISO-303-21;\n",
        face_ids.join(","),
        step.data,
    );
    let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
    let element = decoder.decode_by_id(1).expect("decode");
    let router = GeometryRouter::new();
    // IndexOnly hygiene (used on void hosts / boolean operands) drops the
    // zero-area fan ear from the 5-corner hole-free top face, leaving only
    // the long edge (10,10,1)->(10,0,1) along the shared seam.
    router.set_preserve_triangle_order(true);
    let mesh = router.process_element(&element, &mut decoder).expect("mesh");

    assert_eq!(open_edges(&mesh), 0, "shared seam with hole-free neighbour must stay closed");
    let found_vol = volume(&mesh);
    assert!(
        (found_vol - 196.0).abs() <= 1e-3,
        "volume {found_vol} != expected 196.0"
    );
}
