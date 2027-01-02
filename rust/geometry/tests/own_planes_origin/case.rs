// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A wall on the planes of the file can get another origin than the one on the grid: origins
//! are the middle of the finished wall, rounded to the grid of the cut. Every corner is
//! stored from the origin it comes with, so the wall is where the file has it either way.
//! Shared by path by the native test and the one in `rust/wasm-bindings`.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

/// The grid of the analytic cut (m).
const GRID: f64 = 1.0 / 65_536.0;
/// Half of the wall's thickness, and where the recess ends in the file (m). On the grid it
/// ends at 0.
const HALF: f64 = 0.125;
const END: f64 = 6.0e-6;
/// Less than a tenth of `END`. `f32` adds under 0.01 um about the middle of this wall.
const TOL: f64 = 1.0e-7;

/// A wall of 4 m x 3 m on a site `y` m away, whose side of -y is taken off up to `end`.
fn wall(y: f64, end: f64, local_frame: bool) -> Mesh {
    let content = format!(
        "DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCCARTESIANPOINT((0.,{y:?},0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCLOCALPLACEMENT($,#4);
#6=IFCSITE('site',$,$,$,$,#5,$,$,.ELEMENT.,$,$,$,$,$);
#7=IFCLOCALPLACEMENT(#5,#2);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCDIRECTION((0.,1.,0.));
#10=IFCDIRECTION((1.,0.,0.));
#11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,0.25);
#12=IFCEXTRUDEDAREASOLID(#11,#2,#8,3.);
#13=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#20=IFCWALL('wall',$,$,$,$,#7,#14,$,$);
#21=IFCCARTESIANPOINT((0.,-0.25,1.5));
#22=IFCAXIS2PLACEMENT3D(#21,#9,#10);
#23=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,3.);
#24=IFCEXTRUDEDAREASOLID(#23,#22,#8,{:.9});
#25=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#24));
#26=IFCPRODUCTDEFINITIONSHAPE($,$,(#25));
#30=IFCOPENINGELEMENT('recess',$,$,$,$,#7,#26,$,$);
#31=IFCRELVOIDSELEMENT('void',$,$,$,#20,#30);
ENDSEC;",
        0.25 + end
    );
    let mut decoder = EntityDecoder::new(&content);
    let wall = decoder.decode_by_id(20).unwrap();
    let voids = FxHashMap::from_iter([(20, vec![30])]);
    GeometryRouter::with_scale_and_local_frame(1.0, local_frame)
        .process_element_with_voids(&wall, &mut decoder, &voids)
        .unwrap()
}

/// Every corner of `mesh` is at one of the two `planes` across the wall, and both are there.
fn assert_at(mesh: &Mesh, planes: [f64; 2], name: &str) {
    let across: Vec<f64> = mesh.positions.chunks_exact(3).map(|p| mesh.origin[1] + f64::from(p[1])).collect();
    let on = |c: f64, plane: f64| (c - plane).abs() < TOL;
    assert!(across.iter().all(|&c| planes.iter().any(|&plane| on(c, plane))), "{name}: {across:?}, not {planes:?}");
    assert!(planes.iter().all(|&plane| across.iter().any(|&c| on(c, plane))), "{name}: {across:?}, not {planes:?}");
}

/// The middle of the finished wall is 3 um further out than on the grid, and half a grid step
/// lies between the two. The wall whose recess ends on the grid in the file is the same as the
/// first one on the grid.
pub fn assert_each_corner_is_stored_from_its_own_origin() {
    // As the browser stores every wall, and as all do 1 km out and further.
    for (name, site, local_frame) in [("browser", 16.0, true), ("native, far away", 10_000.0, false)] {
        let y = site + 0.5 * GRID - END / 4.0;
        let (file, grid) = (wall(y, END, local_frame), wall(y, 0.0, local_frame));
        assert_eq!(
            [0, 1, 2].map(|k| (file.origin[k] - grid.origin[k]) / GRID),
            [0.0, 1.0, 0.0],
            "{name}: the origins are a grid step apart, {:?} and {:?}",
            file.origin,
            grid.origin
        );
        assert_at(&file, [y + END, y + HALF], name);
        assert_at(&grid, [y, y + HALF], name);
    }
}
