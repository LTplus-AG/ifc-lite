// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A large slab turned in plan, with a grid of openings of two overlapping
//! boxes (#15111). The slab used up its allowance of incidence work, every
//! later cut was refused and a larger, straight box was cut in its place.

use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::Mesh;
use ifc_lite_processing::{process, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::signed_volume;
use std::collections::HashMap;
use std::fmt::Write;

#[path = "common/host_volume.rs"]
mod host_volume;

const SLAB: u32 = 22;
const PITCH: f64 = 700.0;

/// A slab of 400 mm turned by 33 degrees, with `places` x `places` openings.
/// The second box of each sits `higher` than the first. Lengths in mm.
fn slab(places: u32, higher: f64) -> (String, f64) {
    let side = f64::from(places) * PITCH + 400.0;
    let (sin, cos) = 33.0_f64.to_radians().sin_cos();
    let mut ifc = format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION(({cos:?},{sin:?},0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.01,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#5),#7);
#9=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#10=IFCLOCALPLACEMENT($,#9);
#20=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#104));
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#20));
#{SLAB}=IFCSLAB('0000000000000000000002',$,'Slab',$,$,#10,#21,$,.FLOOR.);
"
    );
    let mut solid = |id: u32, [x, y]: [f64; 2], [dx, dy]: [f64; 2], from: f64, depth: f64| {
        write!(
            ifc,
            "#{id}=IFCCARTESIANPOINT(({x:?},{y:?},{from:?}));
#{}=IFCAXIS2PLACEMENT3D(#{id},$,$);
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{dx:?},{dy:?});
#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{depth:?});
",
            id + 1, id + 2, id + 4, id + 2, id + 1,
        )
        .unwrap();
    };
    solid(100, [0.0, 0.0], [side, side], -400.0, 400.0);
    for place in 0..places * places {
        let at = |k: u32| (f64::from(k) - f64::from(places - 1) / 2.0) * PITCH;
        let (x, y) = (at(place % places), at(place / places));
        let id = 1_000 + 20 * place;
        // Wholly inside the slab, as void formers are.
        solid(id, [x - 100.0, y], [300.0, 500.0], -300.0, 212.0);
        solid(id + 5, [x + 100.0, y], [300.0, 400.0], -300.0 + higher, 212.0);
    }
    for place in 0..places * places {
        let id = 1_000 + 20 * place;
        write!(
            ifc,
            "#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{},#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('{:022}',$,$,$,$,#10,#{},$,$);
#{}=IFCRELVOIDSELEMENT('{:022}',$,$,$,#{SLAB},#{});
",
            id + 10, id + 4, id + 9, id + 11, id + 10, id + 12, 2 * id, id + 11, id + 13, 2 * id + 1, id + 12,
        )
        .unwrap();
    }
    ifc += "ENDSEC;\nEND-ISO-10303-21;\n";
    // Two boxes of 300 x 500 and 300 x 400 mm that share 100 x 400 mm, there
    // over the height they have in common.
    let cavity = (300.0 * 500.0 + 300.0 * 400.0) * 212.0 - 100.0 * 400.0 * (212.0 - higher);
    (ifc, (side * side * 400.0 - f64::from(places * places) * cavity) * 1.0e-9)
}

/// All parts of the slab as one mesh. Their edges only close together.
fn whole_slab(result: &ProcessingResult) -> Mesh {
    let mut parts = result.meshes.iter().filter(|m| m.express_id == SLAB).peekable();
    let origin = parts.peek().expect("a slab").origin;
    let mut slab = Mesh::new();
    for part in parts {
        assert_eq!(part.origin, origin, "parts in one frame");
        let base = (slab.positions.len() / 3) as u32;
        slab.positions.extend_from_slice(&part.positions);
        slab.indices.extend(part.indices.iter().map(|i| i + base));
    }
    slab
}

/// The closed surfaces that enclose no material: groups of triangles that
/// share corners, with their faces turned inwards.
fn cavities(slab: &Mesh) -> usize {
    fn root(parent: &mut [usize], mut k: usize) -> usize {
        while parent[k] != k {
            parent[k] = parent[parent[k]];
            k = parent[k];
        }
        k
    }
    let mut corners = HashMap::new();
    let corner = |i: &u32| {
        let at = 3 * *i as usize;
        let next = corners.len();
        *corners.entry([0, 1, 2].map(|k| slab.positions[at + k].to_bits())).or_insert(next)
    };
    let corner: Vec<usize> = slab.indices.iter().map(corner).collect();
    let mut parent: Vec<usize> = (0..corners.len()).collect();
    for t in corner.chunks_exact(3) {
        for pair in t.windows(2) {
            let (a, b) = (root(&mut parent, pair[0]), root(&mut parent, pair[1]));
            parent[a] = b;
        }
    }
    let mut shells: HashMap<usize, Vec<u32>> = HashMap::new();
    for (t, indices) in corner.chunks_exact(3).zip(slab.indices.chunks_exact(3)) {
        shells.entry(root(&mut parent, t[0])).or_default().extend_from_slice(indices);
    }
    let volumes = shells.values().map(|indices| signed_volume(&slab.positions, indices));
    volumes.filter(|v| *v < 0.0).count()
}

fn every_opening_is_cut(places: u32, higher: f64) {
    let (ifc, expected) = slab(places, higher);
    check_slab(ifc.as_bytes(), places, higher, expected);
}

fn check_slab(ifc: &[u8], places: u32, higher: f64, expected: f64) {
    let result = process(ifc, &ProcessingRequest::full_pass(), &mut ());
    let volume = host_volume::volume(&result, SLAB);
    println!("{places} x {places}, {higher} mm: {volume:.4} of {expected:.4} m3, {} failed", result.stats.total_csg_failures);
    if let Some(diag) = &result.stats.geometry_diagnostics {
        assert_eq!(diag.total_budget_refusals, 0, "{:?}", diag.budget_refusals);
    }
    assert_eq!(result.stats.total_csg_failures, 0, "{places} x {places}: refused cuts");
    assert!((volume - expected).abs() < 1.0e-4 * f64::from(places * places), "{volume} m3, not {expected}");
    let slab = whole_slab(&result);
    let edges = EdgeLedger::build_raw(&slab.positions, &slab.indices, VertexKey::Bits, Degenerate::SkipEdge);
    assert_eq!(edges.undirected_defects(), 0, "{places} x {places}: open edges");
    assert_eq!(cavities(&slab), (places * places) as usize, "{places} x {places}: closed cavities");
}

#[test]
fn boxes_at_different_heights() {
    every_opening_is_cut(12, 20.0);
}

#[test]
fn boxes_at_different_heights_in_a_smaller_slab() {
    every_opening_is_cut(11, 20.0);
}

#[test]
fn boxes_at_the_same_height() {
    every_opening_is_cut(12, 0.0);
}

#[test]
fn eight_by_eight_at_different_heights_15111() {
    every_opening_is_cut(8, 20.0);
}

#[test]
fn nine_by_nine_at_the_same_height_15111() {
    every_opening_is_cut(9, 0.0);
}

/// The issue's compact input gives all 64 openings the same shape #41.
/// Their own placements matter. The generated 8 x 8 uses separate solids.
#[test]
fn original_shared_shape_slab_15111() {
    // 6 x 6 x 0.4 minus 64 unions of 0.04956 m3 each.
    check_slab(include_bytes!("fixtures/issue_15111.ifc"), 8, 20.0, 11.22816);
}

/// The 33° equal-height case left six defective edges despite a passing
/// volume and zero reported failures (#15111, additional case in #15461).
#[test]
fn equal_height_11_by_11_closes_after_rotation() {
    every_opening_is_cut(11, 0.0);
}
