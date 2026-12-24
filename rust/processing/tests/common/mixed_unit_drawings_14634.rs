// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: what the two projects of [`super::mixed_units`] hold beside their
//! solids: symbols, a grid, an alignment, bars, a storey, layers and a
//! quantity. Both describe equal sizes, each in its own numbers. The exceptions
//! are two shapes drawn by both projects, which hold one set of numbers:
//! [`SHARED_NOTE`] and [`SHARED_BAR`].

#![allow(dead_code)] // each including test uses its part

use super::mixed_units::{id, model, Units, WALL};

/// Placed and elevated 3 m above the site.
pub const STOREY: u32 = 300;
/// The set of one 0.3 m layer that the wall has.
pub const LAYER_SET: u32 = 312;
/// A line of 2 m and a quarter circle of radius 1 m.
pub const NOTE: u32 = 320;
/// A line of 2 units.
pub const SHARED_NOTE: u32 = 335;
/// One axis of 10 m.
pub const GRID: u32 = 340;
/// A quarter circle of radius 100 m.
pub const ALIGNMENT: u32 = 350;
/// A quarter circle of radius 1 m, 20 mm thick.
pub const BAR: u32 = 360;
/// The quantity set of the wall: a length of 4 m.
pub const QUANTITIES: u32 = 370;
/// An arc of 1 angle unit with a radius of 1 unit, 0.02 units thick.
pub const SHARED_BAR: u32 = 380;
/// The relation that contains all of these in the project's site.
pub const CONTAINS: u32 = 390;

/// [`model`] with these records added to each project.
pub fn drawn(units: [Units; 2]) -> String {
    with_drawings(&model(units), units)
}

/// The same for a text that already changed the units of a [`model`].
pub fn with_drawings(model: &str, units: [Units; 2]) -> String {
    let (head, tail) = model.rsplit_once("ENDSEC;").expect("a data section");
    let mut file = format!(
        "{head}#60=IFCCARTESIANPOINT((2.,0.));\n#61=IFCCARTESIANPOINT((0.,0.));\n#62=IFCPOLYLINE((#61,#60));\n\
         #63=IFCSHAPEREPRESENTATION(#20,'Annotation','Annotation2D',(#62));\n#64=IFCREPRESENTATIONMAP(#13,#63);\n\
         #70=IFCCIRCLE(#13,1.);\n#71=IFCTRIMMEDCURVE(#70,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(1.)),.T.,.PARAMETER.);\n\
         #72=IFCSWEPTDISKSOLID(#71,0.01,$,$,$);\n#73=IFCSHAPEREPRESENTATION(#20,'Body','AdvancedSweptSolid',(#72));\n\
         #74=IFCPRODUCTDEFINITIONSHAPE($,$,(#73));\n"
    );
    for (project, unit) in units.into_iter().enumerate() {
        file.push_str(&project_records(project, unit));
    }
    file + "ENDSEC;" + tail
}

fn project_records(project: usize, unit: Units) -> String {
    let r = |offset: u32| id(project, offset);
    let m = |metres: f64| format!("{:?}", metres / unit.metres);
    let guid = |tag: &str| format!("0{tag:_<20}{project}");
    let quarter = if unit.degrees { "90.".to_string() } else { format!("{:?}", std::f64::consts::FRAC_PI_2) };
    // `at` is the circle, `at + 1` the trimmed quarter of it.
    let arc = |at: u32, radius: f64| {
        format!(
            "#{}=IFCCIRCLE(#13,{});\n#{}=IFCTRIMMEDCURVE(#{},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE({quarter})),.T.,.PARAMETER.);\n",
            r(at), m(radius), r(at + 1), r(at)
        )
    };
    let shape = |at: u32, identifier: &str, kind: &str, item: String| {
        format!(
            "#{rep}=IFCSHAPEREPRESENTATION(#20,'{identifier}','{kind}',({item}));\n#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{rep}));\n",
            r(at + 1), rep = r(at)
        )
    };
    [
        format!(
            "#{storey}=IFCBUILDINGSTOREY('{}',$,'L',$,$,#{lp},$,$,.ELEMENT.,{h});\n#{lp}=IFCLOCALPLACEMENT(#14,#{ap});\n\
             #{ap}=IFCAXIS2PLACEMENT3D(#{pt},$,$);\n#{pt}=IFCCARTESIANPOINT((0.,0.,{h}));\n\
             #{}=IFCRELAGGREGATES('{}',$,$,$,#{},(#{storey}));\n",
            guid("storey"), r(304), guid("levels"), r(110),
            storey = r(STOREY), lp = r(301), ap = r(302), pt = r(303), h = m(3.0)
        ),
        format!(
            "#{mat}=IFCMATERIAL('Concrete',$,$);\n#{layer}=IFCMATERIALLAYER(#{mat},{},$,$,$,$,$);\n\
             #{set}=IFCMATERIALLAYERSET((#{layer}),$,$);\n#{}=IFCRELASSOCIATESMATERIAL('{}',$,$,$,(#{}),#{set});\n",
            m(0.3), r(313), guid("material"), r(WALL), mat = r(310), layer = r(311), set = r(LAYER_SET)
        ),
        format!(
            "#{line}=IFCPOLYLINE((#61,#{end}));\n#{end}=IFCCARTESIANPOINT(({},0.));\n\
             #{}=IFCANNOTATION('{}',$,'N',$,$,#14,#{});\n",
            m(2.0), r(NOTE), guid("note"), r(328), line = r(321), end = r(322)
        ),
        arc(323, 1.0),
        shape(327, "Annotation", "Annotation2D", format!("#{},#{}", r(321), r(324))),
        format!(
            "#{}=IFCANNOTATION('{}',$,'M',$,$,#14,#{});\n#{}=IFCMAPPEDITEM(#64,#51);\n",
            r(SHARED_NOTE), guid("sharednote"), r(338), r(336)
        ),
        shape(337, "Annotation", "MappedRepresentation", format!("#{}", r(336))),
        format!(
            "#{}=IFCGRID('{}',$,'G',$,$,#14,$,(#{axis}),$,$,$);\n#{axis}=IFCGRIDAXIS('A',#{line},.T.);\n\
             #{line}=IFCPOLYLINE((#61,#{end}));\n#{end}=IFCCARTESIANPOINT(({},0.));\n",
            r(GRID), guid("grid"), m(10.0), axis = r(341), line = r(342), end = r(343)
        ),
        format!(
            "#{}=IFCALIGNMENT('{}',$,'A',$,$,#14,#{},$,$);\n#{seg}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{});\n\
             #{}=IFCCOMPOSITECURVE((#{seg}),.F.);\n",
            r(ALIGNMENT), guid("alignment"), r(356), r(352), r(354), seg = r(353)
        ),
        arc(351, 100.0),
        shape(355, "Axis", "Curve3D", format!("#{}", r(354))),
        format!(
            "#{}=IFCREINFORCINGBAR('{}',$,'R',$,$,#14,#{},$,$,{},$,$,$,$);\n#{}=IFCSWEPTDISKSOLID(#{},{},$,$,$);\n",
            r(BAR), guid("bar"), r(365), m(0.02), r(363), r(362), m(0.01)
        ),
        arc(361, 1.0),
        shape(364, "Body", "AdvancedSweptSolid", format!("#{}", r(363))),
        format!(
            "#{set}=IFCELEMENTQUANTITY('{}',$,'Qto_WallBaseQuantities',$,$,(#{q}));\n#{q}=IFCQUANTITYLENGTH('Length',$,$,{},$);\n\
             #{}=IFCRELDEFINESBYPROPERTIES('{}',$,$,$,(#{}),#{set});\n",
            guid("quantities"), m(4.0), r(372), guid("defines"), r(WALL), set = r(QUANTITIES), q = r(371)
        ),
        format!(
            "#{}=IFCREINFORCINGBAR('{}',$,'Q',$,$,#14,#74,$,$,$,$,$,$,$);\n",
            r(SHARED_BAR), guid("sharedbar")
        ),
        format!(
            "#{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('{}',$,$,$,(#{},#{},#{},#{},#{},#{}),#{});\n",
            r(CONTAINS), guid("drawings"), r(NOTE), r(SHARED_NOTE), r(GRID), r(ALIGNMENT), r(BAR), r(SHARED_BAR), r(110)
        ),
    ]
    .concat()
}
