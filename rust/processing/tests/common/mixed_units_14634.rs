// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: two projects that draw the same things in different units. Shared by
//! the native tests and the browser batch tests (by path), so both pipelines
//! answer for the same file.
//!
//! Every object of project `i` has the id base `1000 * (i + 1)`. The two
//! projects describe equal sizes, except for the beam: both draw the one
//! `IfcRepresentationMap` #50, whose numbers are 2 x 1 x 4 in the units of the
//! project that draws it.

#![allow(dead_code)] // each including test uses its part

use std::collections::BTreeMap;

/// One project's units: the length prefix in the file, its size in metres, and
/// whether angles are in degrees.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Units {
    pub prefix: &'static str,
    pub metres: f64,
    pub degrees: bool,
}

pub const METRE: Units = Units { prefix: "$", metres: 1.0, degrees: false };
pub const MILLIMETRE_DEGREE: Units = Units { prefix: ".MILLI.", metres: 0.001, degrees: true };
/// Metres again, so only the angle differs from [`METRE`].
pub const METRE_DEGREE: Units = Units { prefix: "$", metres: 1.0, degrees: true };

pub const WALL: u32 = 0;
pub const DOOR: u32 = 1;
/// A quarter turn of a 1 x 1 profile about an axis 1 m beside it.
pub const BEND: u32 = 2;
pub const BEAM: u32 = 3;
/// A type with its own shape, tied to the project by a declaration.
pub const TYPE: u32 = 4;
/// Contained nowhere; there is one, written in the first project's units.
pub const UNOWNED: u32 = 900;

pub fn id(project: usize, object: u32) -> u32 {
    1000 * (project as u32 + 1) + object
}

/// The file's text. `units[0]` is the first project in the file.
pub fn model(units: [Units; 2]) -> String {
    let mut file = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #10=IFCCARTESIANPOINT((0.,0.,0.));\n#11=IFCDIRECTION((0.,0.,1.));\n#12=IFCDIRECTION((1.,0.,0.));\n\
         #13=IFCAXIS2PLACEMENT3D(#10,#11,#12);\n#14=IFCLOCALPLACEMENT($,#13);\n\
         #20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#13,$);\n\
         #40=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n#41=IFCEXTRUDEDAREASOLID(#40,#13,#11,4.);\n\
         #42=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#41));\n#50=IFCREPRESENTATIONMAP(#13,#42);\n\
         #51=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,1.,$);\n",
    );
    for (project, unit) in units.into_iter().enumerate() {
        file.push_str(&project_records(project, unit));
    }
    let m = |metres: f64| format!("{:?}", metres / units[0].metres);
    file.push_str(&format!(
        "#901=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{},{});\n#902=IFCEXTRUDEDAREASOLID(#901,#13,#11,{});\n\
         #903=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#902));\n#904=IFCPRODUCTDEFINITIONSHAPE($,$,(#903));\n\
         #{UNOWNED}=IFCWALL('0UnOwNeDwAlLuNoWnEdWaL',$,'U',$,$,#14,#904,$,$);\nENDSEC;\nEND-ISO-10303-21;\n",
        m(4.0), m(0.3), m(3.0)
    ));
    file
}

/// Metres, then a project that has a length unit with an overflowing factor.
pub fn with_a_refused_unit() -> String {
    let refused = model([METRE, MILLIMETRE_DEGREE]).replace(
        "#2102=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
        "#2102=IFCCONVERSIONBASEDUNIT(#2104,.LENGTHUNIT.,'BROKEN',#2107);\n\
         #2107=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),#1102);",
    );
    assert!(refused.contains("'BROKEN'"), "premise: the second project's unit is replaced");
    refused
}

fn project_records(project: usize, unit: Units) -> String {
    let base = 1000 * (project + 1);
    let r = |offset: usize| base + offset;
    let m = |metres: f64| format!("{:?}", metres / unit.metres);
    let quarter = if unit.degrees { "90.".to_string() } else { format!("{:?}", std::f64::consts::FRAC_PI_2) };
    let angle = if unit.degrees {
        format!(
            "#{a}=IFCCONVERSIONBASEDUNIT(#{dim},.PLANEANGLEUNIT.,'DEGREE',#{mwu});\n#{dim}=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);\n\
             #{mwu}=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#{rad});\n\
             #{rad}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
            a = r(103), dim = r(104), mwu = r(105), rad = r(106)
        )
    } else {
        format!("#{}=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n", r(103))
    };
    let body = |rep: usize, profile: (f64, f64), depth: f64| {
        format!(
            "#{p}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{x},{y});\n#{s}=IFCEXTRUDEDAREASOLID(#{p},#13,#11,{z});\n\
             #{sr}=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#{s}));\n#{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{sr}));\n",
            p = rep, s = rep + 1, sr = rep + 2, pds = rep + 3, x = m(profile.0), y = m(profile.1), z = m(depth)
        )
    };
    let guid = |tag: &str| format!("0{tag:_<20}{project}");
    let mut out = format!(
        "#{p}=IFCPROJECT('{}',$,'P{project}',$,$,$,$,(#20),#{ua});\n#{ua}=IFCUNITASSIGNMENT((#{len},#{ang}));\n\
         #{len}=IFCSIUNIT(*,.LENGTHUNIT.,{},.METRE.);\n",
        guid("project"), unit.prefix, p = r(100), ua = r(101), len = r(102), ang = r(103)
    );
    out.push_str(&angle);
    out.push_str(&body(r(200), (4.0, 0.3), 3.0)); // wall
    out.push_str(&body(r(210), (1.0, 1.0), 2.0)); // opening, right through the wall
    out.push_str(&body(r(220), (0.9, 0.1), 2.0)); // door
    out.push_str(&body(r(230), (5.0, 0.2), 1.0)); // type
    out.push_str(&format!(
        "#{}=IFCREPRESENTATIONMAP(#13,#{});\n\
         #{prof}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{pp},{one},{one});\n#{pp}=IFCAXIS2PLACEMENT2D(#{po},$);\n\
         #{po}=IFCCARTESIANPOINT(({mid},0.));\n#{ax}=IFCAXIS1PLACEMENT(#10,#{dir});\n#{dir}=IFCDIRECTION((0.,1.,0.));\n\
         #{solid}=IFCREVOLVEDAREASOLID(#{prof},#13,#{ax},{quarter});\n\
         #{sr}=IFCSHAPEREPRESENTATION(#20,'Body','SweptSolid',(#{solid}));\n#{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{sr}));\n",
        r(239), r(232),
        prof = r(240), pp = r(241), po = r(242), ax = r(243), dir = r(244), solid = r(245), sr = r(246), pds = r(247),
        one = m(1.0), mid = m(1.5)
    ));
    out.push_str(&format!(
        "#{mi}=IFCMAPPEDITEM(#50,#51);\n#{sr}=IFCSHAPEREPRESENTATION(#20,'Body','MappedRepresentation',(#{mi}));\n\
         #{pds}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{sr}));\n",
        mi = r(250), sr = r(251), pds = r(252)
    ));
    out.push_str(&format!(
        "#{site}=IFCSITE('{}',$,'S',$,$,#14,$,$,.ELEMENT.,$,$,$,$,$);\n\
         #{wall}=IFCWALL('{}',$,'W',$,$,#14,#{wall_shape},$,$);\n#{door}=IFCDOOR('{}',$,'D',$,$,#14,#{door_shape},$,$,$,$,$,$);\n\
         #{bend}=IFCPIPEFITTING('{}',$,'E',$,$,#14,#{bend_shape},$,$);\n#{beam}=IFCBEAM('{}',$,'B',$,$,#14,#{beam_shape},$,$);\n\
         #{ty}=IFCWALLTYPE('{}',$,'T',$,$,$,(#{map}),$,$,.STANDARD.);\n#{opening}=IFCOPENINGELEMENT('{}',$,'O',$,$,#14,#{opening_shape},$,$);\n",
        guid("site"), guid("wall"), guid("door"), guid("bend"), guid("beam"), guid("type"), guid("opening"),
        site = r(110), wall = r(WALL as usize), door = r(DOOR as usize), bend = r(BEND as usize), beam = r(BEAM as usize),
        ty = r(TYPE as usize), opening = r(111), wall_shape = r(203), door_shape = r(223), bend_shape = r(247),
        beam_shape = r(252), map = r(239), opening_shape = r(213)
    ));
    // The door is tied to the project through its opening alone.
    out.push_str(&format!(
        "#{}=IFCRELAGGREGATES('{}',$,$,$,#{},(#{}));\n\
         #{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#{},#{},#{}),#{});\n\
         #{}=IFCRELVOIDSELEMENT('{}',$,$,$,#{},#{});\n#{}=IFCRELFILLSELEMENT('{}',$,$,$,#{},#{});\n\
         #{}=IFCRELDECLARES('{}',$,$,$,#{},(#{}));\n",
        r(120), guid("agg"), r(100), r(110),
        r(121), guid("contains"), r(WALL as usize), r(BEND as usize), r(BEAM as usize), r(110),
        r(122), guid("voids"), r(WALL as usize), r(111),
        r(123), guid("fills"), r(111), r(DOOR as usize),
        r(124), guid("declares"), r(100), r(TYPE as usize),
    ));
    out
}

/// What the meshes of one element add up to.
#[derive(Clone, Copy, Debug)]
pub struct Drawn {
    min: [f64; 3],
    max: [f64; 3],
    volume: f64,
}

/// Add one mesh to its element. Positions are relative to `origin`.
pub fn collect(drawn: &mut BTreeMap<u32, Drawn>, id: u32, positions: &[f32], indices: &[u32], origin: [f64; 3]) {
    let corner = |index: u32| -> [f64; 3] {
        std::array::from_fn(|axis| origin[axis] + f64::from(positions[index as usize * 3 + axis]))
    };
    let entry = drawn.entry(id).or_insert(Drawn { min: [f64::INFINITY; 3], max: [f64::NEG_INFINITY; 3], volume: 0.0 });
    for triangle in indices.chunks_exact(3) {
        let [a, b, c] = [corner(triangle[0]), corner(triangle[1]), corner(triangle[2])];
        for point in [a, b, c] {
            for (axis, value) in point.into_iter().enumerate() {
                entry.min[axis] = entry.min[axis].min(value);
                entry.max[axis] = entry.max[axis].max(value);
            }
        }
        entry.volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0;
    }
}

/// Every element of [`model`] at its true size, in metres.
pub fn assert_true_sizes(drawn: &BTreeMap<u32, Drawn>, units: [Units; 2]) {
    let check = |id: u32, size: [f64; 3], volume: f64| {
        let got = drawn.get(&id).unwrap_or_else(|| panic!("{units:?}: #{id} is not drawn"));
        let extent: [f64; 3] = std::array::from_fn(|axis| got.max[axis] - got.min[axis]);
        // Two parts in ten thousand; the arc of the bend is made of chords.
        let near = extent.iter().zip(size).all(|(got, want)| (got - want).abs() <= 2e-4 * want)
            && (got.volume.abs() - volume).abs() <= 0.04 * volume;
        assert!(near, "{units:?}: #{id} is {extent:?} m and {} m3, expected {size:?} m and {volume} m3", got.volume);
    };
    for (project, unit) in units.into_iter().enumerate() {
        check(id(project, WALL), [4.0, 0.3, 3.0], 4.0 * 0.3 * 3.0 - 0.3 * 2.0);
        check(id(project, DOOR), [0.9, 0.1, 2.0], 0.9 * 0.1 * 2.0);
        check(id(project, BEND), [2.0, 1.0, 2.0], std::f64::consts::PI / 4.0 * (4.0 - 1.0));
        check(id(project, TYPE), [5.0, 0.2, 1.0], 1.0);
        let m = unit.metres;
        check(id(project, BEAM), [2.0 * m, m, 4.0 * m], 8.0 * m * m * m);
    }
    check(UNOWNED, [4.0, 0.3, 3.0], 3.6);
}
