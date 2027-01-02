// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Files with one `IfcProject` or several in different units, far from the
//! origin (#14634). Shared by the tests of several crates.
#![allow(dead_code)]

use std::fmt::Write;

#[derive(Clone, Copy, Debug)]
pub struct Unit {
    pub name: &'static str,
    pub prefix: &'static str,
    pub per_metre: f64,
}
pub const METRE: Unit = Unit { name: "m", prefix: "$", per_metre: 1.0 };
pub const MILLI: Unit = Unit { name: "mm", prefix: ".MILLI.", per_metre: 1000.0 };
pub const ORDERS: [[Unit; 2]; 2] = [[METRE, MILLI], [MILLI, METRE]];

/// East and north of the first wall, in metres.
pub const FAR: [(f64, f64); 2] = [(500_000.0, 500_000.0), (500_000.0, 5_000_000.0)];

/// What a test varies beside units, wall counts and place.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Shape {
    /// The last project's `IFCPROJECT` record comes after all its elements.
    pub late_project: bool,
    /// The last project has the file's only `IfcSite`, at the first wall and
    /// turned a quarter. Nothing is placed relative to it.
    pub site: bool,
}

/// Express id of the first record of project `index`: its `IFCPROJECT`.
pub fn project_id(index: usize) -> u32 {
    1000 + 100_000 * index as u32
}

/// Place of wall `wall` of project `project` in metres: rows 10 m apart per
/// wall and 20 m apart per project, each wall on its row's grid line.
pub fn wall_place((east, north): (f64, f64), project: usize, wall: usize) -> (f64, f64) {
    (east + 10.0 * wall as f64, north + 20.0 * project as f64)
}

/// The offset both pipelines must pick: the upper median of the first 50 walls.
pub fn expected_offset(counts: &[usize], far: (f64, f64)) -> (f64, f64, f64) {
    let places: Vec<_> = counts
        .iter()
        .enumerate()
        .flat_map(|(project, &count)| (0..count).map(move |wall| wall_place(far, project, wall)))
        .take(50)
        .collect();
    let median = |axis: fn(&(f64, f64)) -> f64| {
        let mut values: Vec<f64> = places.iter().map(axis).collect();
        values.sort_by(f64::total_cmp);
        values[values.len() / 2]
    };
    (median(|p| p.0), median(|p| p.1), 0.0)
}

/// `counts[i]` walls of 2 x 1 x 3 m in project `i`, each project with a grid
/// whose axis A runs 7 m east from the placement of its first wall.
pub fn model(units: &[Unit], counts: &[usize], far: (f64, f64), shape: Shape) -> String {
    let mut out = String::from(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('mixed-units.ifc','2026-12-31T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCDIRECTION((0.,0.,1.));
#7=IFCCARTESIANPOINT((0.,0.));
#8=IFCAXIS2PLACEMENT2D(#7,$);
#9=IFCDIRECTION((0.,1.,0.));
",
    );
    for (index, (unit, &count)) in units.iter().zip(counts).enumerate() {
        let shape = if index + 1 == units.len() { shape } else { Shape::default() };
        write_project(&mut out, index, unit, count, far, shape);
    }
    out.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    out
}

fn write_project(out: &mut String, index: usize, unit: &Unit, count: usize, far: (f64, f64), shape: Shape) {
    let p = project_id(index);
    let id = |offset: u32| p + offset;
    let n = |metres: f64| format!("{:?}", metres * unit.per_metre);
    let placed = |base: u32, parent: &str, (east, north): (f64, f64), turn: &str| {
        format!(
            "#{0}=IFCCARTESIANPOINT(({1},{2},0.));\n#{3}=IFCAXIS2PLACEMENT3D(#{0},{turn});\n#{4}=IFCLOCALPLACEMENT({parent},#{3});\n",
            base + 1, n(east), n(north), base + 2, base + 3,
        )
    };
    let project = format!("#{p}=IFCPROJECT('{p:022}',$,'P',$,$,$,$,(#{}),#{});\n", id(3), id(2));
    write!(
        out,
        "#{}=IFCSIUNIT(*,.LENGTHUNIT.,{},.METRE.);
#{}=IFCUNITASSIGNMENT((#{}));
#{}=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
",
        id(1), unit.prefix, id(2), id(1), id(3),
    )
    .unwrap();
    if !shape.late_project {
        out.push_str(&project);
    }
    write!(
        out,
        "#{4}=IFCLOCALPLACEMENT($,#5);
#{5}=IFCBUILDINGSTOREY('{5:022}',$,'S',$,$,#{4},$,$,.ELEMENT.,0.);
#{6}=IFCRELAGGREGATES('{6:022}',$,$,$,#{p},(#{5}));
#{7}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#8,{0},{1});
#{8}=IFCEXTRUDEDAREASOLID(#{7},#5,#6,{2});
#{9}=IFCSHAPEREPRESENTATION(#{3},'Body','SweptSolid',(#{8}));
",
        n(2.0), n(1.0), n(3.0), id(3), id(4), id(5), id(6), id(7), id(8), id(9),
    )
    .unwrap();
    if shape.site {
        out.push_str(&placed(id(20), "$", far, "#6,#9"));
        writeln!(out, "#{0}=IFCSITE('{0:022}',$,'Site',$,$,#{1},$,$,.ELEMENT.,$,$,$,$,$);", id(20), id(23)).unwrap();
        writeln!(out, "#{0}=IFCRELAGGREGATES('{0:022}',$,$,$,#{p},(#{1}));", id(24), id(20)).unwrap();
    }
    let storey = format!("#{}", id(4));
    let mut contained = String::new();
    for wall in 0..count {
        let w = id(100 + 10 * wall as u32);
        out.push_str(&placed(w, &storey, wall_place(far, index, wall), "$,$"));
        writeln!(out, "#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));", w + 4, id(9)).unwrap();
        writeln!(out, "#{w}=IFCWALL('{w:022}',$,'W',$,$,#{},#{},$,$);", w + 3, w + 4).unwrap();
        write!(contained, "#{w},").unwrap();
    }
    let g = id(50);
    out.push_str(&placed(g, &storey, wall_place(far, index, 0), "$,$"));
    writeln!(out, "#{}=IFCCARTESIANPOINT(({},0.));", g + 4, n(7.0)).unwrap();
    writeln!(out, "#{}=IFCPOLYLINE((#7,#{}));", g + 5, g + 4).unwrap();
    writeln!(out, "#{}=IFCGRIDAXIS('A',#{},.T.);", g + 6, g + 5).unwrap();
    writeln!(out, "#{g}=IFCGRID('{g:022}',$,'G',$,$,#{},$,(#{}),$,$);", g + 3, g + 6).unwrap();
    writeln!(
        out,
        "#{0}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{0:022}',$,$,$,({contained}#{g}),#{1});",
        id(10), id(5),
    )
    .unwrap();
    if shape.late_project {
        out.push_str(&project);
    }
}

/// Small enough that an f32 keeps a tenth of a millimetre.
pub const NEAR: (f64, f64) = (20.0, 40.0);

pub fn wall(project: usize) -> u32 {
    project_id(project) + 100
}

pub fn close(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() < 1e-3
}

/// Two projects with one wall each, plus `records(index, first id, metres)` of each project.
pub fn two_projects(units: [Unit; 2], records: impl Fn(usize, u32, &dyn Fn(f64) -> String) -> String) -> String {
    let extra: String = units
        .iter()
        .enumerate()
        .map(|(index, unit)| records(index, project_id(index), &|metres| format!("{:?}", metres * unit.per_metre)))
        .collect();
    model(&units, &[1, 1], NEAR, Shape::default())
        .replace("ENDSEC;\nEND-ISO", &format!("{extra}ENDSEC;\nEND-ISO"))
}

pub fn plain(units: [Unit; 2]) -> String {
    two_projects(units, |_, _, _| String::new())
}

/// `ifc` with another record for the one unit of project `project`, written as [`MILLI`].
pub fn with_unit(ifc: &str, project: usize, record: &str) -> String {
    let own = format!("#{}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);", project_id(project) + 1);
    assert!(ifc.contains(&own));
    ifc.replace(&own, record)
}

/// A conversion based unit `id` and its records from `id + 90` on.
pub fn conversion(id: u32, kind: &str, name: &str, exponents: &str, factor: &str, si: &str) -> String {
    format!(
        "#{id}=IFCCONVERSIONBASEDUNIT(#{0},.{kind}.,'{name}',#{1});\n#{0}=IFCDIMENSIONALEXPONENTS{exponents};\n\
         #{1}=IFCMEASUREWITHUNIT({factor},#{2});\n#{2}=IFCSIUNIT(*,.{kind}.,$,{si});",
        id + 90, id + 91, id + 92,
    )
}

pub fn degrees(id: u32) -> String {
    conversion(id, "PLANEANGLEUNIT", "DEGREE", "(0,0,0,0,0,0,0)", "IFCPLANEANGLEMEASURE(0.0174532925199433)", ".RADIAN.")
}
