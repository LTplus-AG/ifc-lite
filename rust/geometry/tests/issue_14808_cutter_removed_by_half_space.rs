// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Issue #14808: a cutter that its own half-space removes completely cuts
//! nothing. `DIFFERENCE(host, DIFFERENCE(column, half-space))` with the plane
//! 2 mm below the column brought the column back, and it cut the host.

use ifc_lite_core::{EntityDecoder, IfcSchema};
use ifc_lite_geometry::{BooleanClippingProcessor, GeometryProcessor, TessellationQuality};

/// Volume in m3 of a 4 x 4 x 1 m plate minus what a half-space leaves of a
/// 2 x 2 m column through its middle, from z = -1 to z = 2. The half-space
/// removes what lies above `plane_z` metres; `bounded` limits it to a 6 m
/// square around the column. The file's length unit is `1 / unit` metres.
fn plate_minus_clipped_column(plane_z: f64, bounded: bool, unit: f64) -> f64 {
    // A square ring from `lo` to `hi` metres at #id..#id+3, closed as #id+4.
    let square = |id: u32, lo: f64, hi: f64| {
        let (lo, hi) = (lo * unit, hi * unit);
        format!(
            "#{id}=IFCCARTESIANPOINT(({lo:?},{lo:?}));\n#{}=IFCCARTESIANPOINT(({hi:?},{lo:?}));\n\
             #{}=IFCCARTESIANPOINT(({hi:?},{hi:?}));\n#{}=IFCCARTESIANPOINT(({lo:?},{hi:?}));\n\
             #{}=IFCPOLYLINE((#{id},#{},#{},#{},#{id}));",
            id + 1, id + 2, id + 3, id + 4, id + 1, id + 2, id + 3,
        )
    };
    // That square extruded from `z` over `height`, as #id+8.
    let block = |id: u32, lo: f64, hi: f64, z: f64, height: f64| {
        format!(
            "{}\n#{}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{});\n#{}=IFCCARTESIANPOINT((0.,0.,{:?}));\n\
             #{}=IFCAXIS2PLACEMENT3D(#{},#2,#3);\n#{}=IFCEXTRUDEDAREASOLID(#{},#{},#2,{:?});",
            square(id, lo, hi),
            id + 5, id + 4, id + 6, z * unit, id + 7, id + 6, id + 8, id + 5, id + 7, height * unit,
        )
    };
    let half_space = if bounded {
        "#43=IFCPOLYGONALBOUNDEDHALFSPACE(#42,.F.,#4,#34);"
    } else {
        "#43=IFCHALFSPACESOLID(#42,.F.);"
    };
    let content = ifc_lite_testkit::step_file(
        "IFC4",
        &[
            "#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));".into(),
            "#3=IFCDIRECTION((1.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);".into(),
            block(10, 0.0, 4.0, 0.0, 1.0),
            block(20, 1.0, 3.0, -1.0, 3.0),
            square(30, -1.0, 5.0),
            format!("#40=IFCCARTESIANPOINT((0.,0.,{:?}));", plane_z * unit),
            "#41=IFCAXIS2PLACEMENT3D(#40,#2,#3);\n#42=IFCPLANE(#41);".into(),
            half_space.into(),
            "#50=IFCBOOLEANRESULT(.DIFFERENCE.,#28,#43);".into(),
            "#51=IFCBOOLEANRESULT(.DIFFERENCE.,#18,#50);".into(),
        ],
    );
    let mut decoder = EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let item = decoder.decode_by_id(51).expect("decode the difference");
    let mesh = BooleanClippingProcessor::new()
        .process(&item, &mut decoder, &IfcSchema::new(), TessellationQuality::Medium)
        .expect("process the difference");
    ifc_lite_testkit::mesh::signed_volume(&mesh.positions, &mesh.indices) / unit.powi(3)
}

#[test]
fn a_cutter_its_own_half_space_removes_cuts_nothing() {
    // The plane 2 mm below the column: nothing of it is left. Half way up the
    // plate: the column's lower part cuts 2 x 2 x 0.5. Above the column: all
    // of it cuts 2 x 2 x 1.
    for (plane_z, exact) in [(-1.002, 16.0), (0.5, 14.0), (3.0, 12.0)] {
        for bounded in [true, false] {
            for unit in [1000.0, 1.0, 1.0 / 0.3048] {
                let volume = plate_minus_clipped_column(plane_z, bounded, unit);
                assert!(
                    (volume - exact).abs() < 1e-4,
                    "plane at {plane_z} m, bounded {bounded}, unit {unit}: {volume} m3, exact {exact}",
                );
            }
        }
    }
}
