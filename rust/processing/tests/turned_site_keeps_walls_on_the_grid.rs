// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! On a turned `IfcSite` away from the origin the native pipeline turns each finished mesh into
//! the frame of the site and stores it in `f32` again. A wall cut on the planes of the file was
//! compared with the one on the grid before that, and the layers can leave corners 10 um apart
//! which the last rounding then makes one. Such a wall stays on the grid, as every wall does in a
//! model with an offset: which site the meshes are turned by is not known where the wall is cut.

use ifc_lite_processing::{process, MeshData, ProcessingRequest};
use std::collections::BTreeSet;

/// Half of the wall's thickness in the file, and on the grid of the cut (m).
const FILE: f64 = 0.124_993;
const GRID: f64 = 0.125;

/// A wall of 4 m x 3 m in two layers that meet 121.95 mm before its middle, which is at `at` on
/// a site with the x axis `turn`. An opening leaves only its last 75 grid steps, 1.1 mm.
fn model(turn: [f64; 2], at: f64, half: f64) -> String {
    let [c, s] = turn;
    let (whole, first, second) = (2.0 * half, half - 0.121_95, half + 0.121_95);
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#5=IFCUNITASSIGNMENT((#4));
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.0000001,#2,$);
#7=IFCPROJECT('1A00000000000000000000',$,'Turned',$,$,$,$,(#6),#5);
#8=IFCCARTESIANPOINT((10000.,20000.,0.));
#9=IFCDIRECTION(({c:?},{s:?},0.));
#10=IFCAXIS2PLACEMENT3D(#8,#3,#9);
#11=IFCLOCALPLACEMENT($,#10);
#12=IFCSITE('1D00000000000000000000',$,'site',$,$,#11,$,$,.ELEMENT.,$,$,$,$,$);
#13=IFCCARTESIANPOINT(({at:?},{at:?},0.));
#14=IFCAXIS2PLACEMENT3D(#13,$,$);
#15=IFCLOCALPLACEMENT(#11,#14);
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,{whole:.9});
#21=IFCEXTRUDEDAREASOLID(#20,#2,#3,3.);
#22=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#21));
#23=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#100=IFCWALL('1B00000000000000000000',$,'wall',$,$,#15,#23,$,.NOTDEFINED.);
#101=IFCMATERIAL('Thin',$,$);
#102=IFCMATERIAL('Thick',$,$);
#103=IFCMATERIALLAYER(#101,{first:.9},$,$,$,$,$);
#104=IFCMATERIALLAYER(#102,{second:.9},$,$,$,$,$);
#105=IFCMATERIALLAYERSET((#103,#104),'Two layers',$);
#106=IFCMATERIALLAYERSETUSAGE(#105,.AXIS2.,.POSITIVE.,-{half:?},$);
#107=IFCRELASSOCIATESMATERIAL('1C00000000000000000000',$,$,$,(#100),#106);
#30=IFCDIRECTION((0.,1.,0.));
#31=IFCDIRECTION((1.,0.,0.));
#32=IFCCARTESIANPOINT((-0.00057220458984375,-0.5,1.5));
#33=IFCAXIS2PLACEMENT3D(#32,#30,#31);
#34=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,3.9988555908203125,3.);
#35=IFCEXTRUDEDAREASOLID(#34,#33,#3,1.);
#36=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#35));
#37=IFCPRODUCTDEFINITIONSHAPE($,$,(#36));
#38=IFCLOCALPLACEMENT(#15,#2);
#200=IFCOPENINGELEMENT('1E00000000000000000000',$,'opening',$,$,#38,#37,$,.OPENING.);
#201=IFCRELVOIDSELEMENT('1F00000000000000000000',$,$,$,#100,#200);
ENDSEC;
END-ISO-10303-21;
"
    )
}

fn wall(turn: [f64; 2], at: f64, half: f64) -> Vec<MeshData> {
    layers(&model(turn, at, half))
}

/// The layers of the finished wall. Both have to be there.
fn layers(content: &str) -> Vec<MeshData> {
    let request = ProcessingRequest::full_pass().layer_slicing(true);
    let mut meshes = process(content.as_bytes(), &request, &mut ()).meshes;
    meshes.retain(|mesh| mesh.express_id == 100 && !mesh.indices.is_empty());
    let layers: BTreeSet<_> = meshes.iter().filter_map(|mesh| mesh.material_id).collect();
    assert_eq!(layers, BTreeSet::from([101, 102]), "the layers");
    meshes
}

fn corners(mesh: &MeshData) -> Vec<[f64; 3]> {
    mesh.positions.chunks_exact(3).map(|p| [0, 1, 2].map(|k| mesh.origin[k] + f64::from(p[k]))).collect()
}

const TURNED: [f64; 2] = [std::f64::consts::FRAC_1_SQRT_2, -std::f64::consts::FRAC_1_SQRT_2];

/// The same wall with the thickness that the grid gives it is not moved by the cut: on the
/// turned site the two are one, far from the site and near it.
#[test]
fn a_wall_on_a_turned_site_is_the_one_on_the_grid() {
    for at in [600.0, 0.0] {
        let (file, grid) = (wall(TURNED, at, FILE), wall(TURNED, at, GRID));
        assert_eq!(file.len(), grid.len());
        for (file, grid) in file.iter().zip(&grid) {
            assert_eq!(file.indices, grid.indices, "at {at}: the triangles");
            let (file, grid) = (corners(file), corners(grid));
            let apart = file.iter().flatten().zip(grid.iter().flatten()).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
            assert!(apart < 1.0e-6, "at {at}: a corner is {apart} m off the one on the grid");
        }
    }
}

/// Near the site the faces of the wall show which of the two it is. With its site at the origin
/// nothing is turned.
#[test]
fn a_site_at_the_origin_lets_the_wall_leave_the_grid() {
    for (turn, site, face) in [(TURNED, "(10000.,20000.,0.)", GRID), ([1.0, 0.0], "(0.,0.,0.)", FILE)] {
        let y: Vec<f64> = layers(&model(turn, 0.0, FILE).replace("(10000.,20000.,0.)", site)).iter().flat_map(corners).map(|p| p[1]).collect();
        for side in [-face, face] {
            assert!(y.iter().any(|y| (y - side).abs() < 1.0e-6), "turn {turn:?}: no face at {side}: {y:?}");
        }
    }
}

/// The wall without layers, `length` m long and with a recess over all of it that ends at `end`:
/// its volume, and how far it gets along `run` and across it.
fn recessed(content: &str, length: f64, end: f64, run: [f64; 2]) -> [f64; 3] {
    let mut content = content.to_string();
    for (from, to) in [
        ("$,$,4.,0.250000000);", format!("$,$,{length:?},0.25);")),
        ("(-0.00057220458984375,-0.5,1.5)", "(0.,-0.25,1.5)".into()),
        ("3.9988555908203125,3.);", format!("{length:?},3.);")),
        ("IFCEXTRUDEDAREASOLID(#34,#33,#3,1.);", format!("IFCEXTRUDEDAREASOLID(#34,#33,#3,{:.9});", 0.25 + end)),
    ] {
        assert_eq!(content.matches(from).count(), 1, "{from}");
        content = content.replace(from, &to);
    }
    let mut meshes = process(content.as_bytes(), &ProcessingRequest::full_pass(), &mut ()).meshes;
    meshes.retain(|mesh| mesh.express_id == 100 && !mesh.indices.is_empty());
    assert_eq!(meshes.len(), 1);
    let corners = corners(&meshes[0]);
    let from = corners[0];
    let volume: f64 = meshes[0].indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| [0, 1, 2].map(|k| corners[i as usize][k] - from[k]));
        (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    }).sum();
    let furthest = |[x, y]: [f64; 2]| corners.iter().map(|p| (p[0] * x + p[1] * y).abs()).fold(0.0, f64::max);
    [volume.abs(), furthest(run), furthest([-run[1], run[0]])]
}

/// A turned site at the origin gives no offset, so nothing is turned in the end: the wall stays
/// along the axis of the site and has the volume of the file. On the grid it is 72 cm³ off.
#[test]
fn a_turned_site_at_the_origin_lets_the_wall_leave_the_grid() {
    let content = model(TURNED, 0.0, GRID).replace("(10000.,20000.,0.)", "(0.,0.,0.)");
    let [volume, along, across] = recessed(&content, 4.0, 6.0e-6, TURNED);
    assert!((along - 2.0).abs() < 1.0e-5 && (across - 0.125).abs() < 1.0e-5, "turned: {along} by {across}");
    let off = (volume - 12.0 * (0.125 - 6.0e-6)).abs();
    assert!(off < 1.0e-5, "{off} m³ off the file");
}

/// A straight wall of 100 m in the model, which is turned back with the first site at the end.
/// Once it is 1.1 km above that site, where the cut is not made in the frame of the site. And
/// once it is on a second, straight site in the same place. With the planes of the file it was
/// 1,487 cm³ off, and is 131 on the grid. Turned by the second site it would still be straight.
#[test]
fn a_wall_that_is_turned_in_the_end_stays_on_the_grid() {
    let above = [
        ("#13=IFCCARTESIANPOINT((0.0,0.0,0.));", "#13=IFCCARTESIANPOINT((0.,0.,1100.));#39=IFCDIRECTION((1.,1.,0.));"),
        ("#14=IFCAXIS2PLACEMENT3D(#13,$,$);", "#14=IFCAXIS2PLACEMENT3D(#13,#3,#39);"),
    ];
    let beside = [
        ("#15=IFCLOCALPLACEMENT(#11,#14);", "#15=IFCLOCALPLACEMENT(#41,#14);#40=IFCAXIS2PLACEMENT3D(#8,$,$);#41=IFCLOCALPLACEMENT($,#40);"),
        ("#101=", "#42=IFCSITE('1D00000000000000000001',$,'second',$,$,#41,$,$,.ELEMENT.,$,$,$,$,$);\n#101="),
    ];
    for (name, place) in [("above", above), ("second site", beside)] {
        let mut content = model(TURNED, 0.0, GRID);
        for (from, to) in place {
            assert_eq!(content.matches(from).count(), 1, "{from}");
            content = content.replace(from, to);
        }
        // The straight wall, turned back by `TURNED`.
        let [volume, along, across] = recessed(&content, 100.0, 3.0e-6, [TURNED[0], -TURNED[1]]);
        assert!((along - 50.0).abs() < 1.0e-4 && (across - 0.125).abs() < 1.0e-4, "{name}: not turned back: {along} by {across}");
        let off = (volume - 300.0 * (0.125 - 3.0e-6)).abs();
        assert!(off < 5.0e-4, "{name}: {off} m³ off the file");
    }
}
