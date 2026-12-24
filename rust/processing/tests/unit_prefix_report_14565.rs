// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A whole geometry load reports each unknown SI prefix once, however many
//! elements read the units (#14565). Every element is meshed on its own
//! decoder, so one that is not seeded with the resolved scales would resolve
//! them, and report, again.
//!
//! The sink is process-wide, so this file is one test in its own binary.

#[path = "../../core/tests/support/report_sink.rs"]
mod report_sink;
use report_sink::{drain, install};

/// `elements` half-cylinders over an arc trimmed by angle, each with its own
/// radius so that none reuses another's mesh, in a file whose length and
/// plane-angle unit have the SI prefixes `length` and `angle`.
fn file(elements: usize, length: &str, angle: &str) -> String {
    let mut data = format!(
        "#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,{length},.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,{angle},.RADIAN.);
#8=IFCLOCALPLACEMENT($,#5);
#9=IFCDIRECTION((0.,0.,1.));
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCAXIS2PLACEMENT2D(#10,$);
"
    );
    for element in 0..elements {
        let id = |offset: usize| 100 + element * 20 + offset;
        let radius = 1.0 + element as f64 / 10.0;
        data += &format!(
            "#{circle}=IFCCIRCLE(#11,{radius:?});
#{arc}=IFCTRIMMEDCURVE(#{circle},(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(3.141592653589793)),.T.,.PARAMETER.);
#{from}=IFCCARTESIANPOINT((-{radius:?},0.));
#{to}=IFCCARTESIANPOINT(({radius:?},0.));
#{chord}=IFCPOLYLINE((#{from},#{to}));
#{first}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{arc});
#{second}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{chord});
#{outline}=IFCCOMPOSITECURVE((#{first},#{second}),.F.);
#{profile}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{outline});
#{solid}=IFCEXTRUDEDAREASOLID(#{profile},#5,#9,1.);
#{shape}=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#{solid}));
#{product}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}));
#{proxy}=IFCBUILDINGELEMENTPROXY('{guid:022}',$,'E',$,$,#8,#{product},$,$);
",
            circle = id(0),
            arc = id(1),
            from = id(2),
            to = id(3),
            chord = id(4),
            first = id(5),
            second = id(6),
            outline = id(7),
            profile = id(8),
            solid = id(9),
            shape = id(10),
            product = id(11),
            proxy = id(12),
            guid = id(12),
        );
    }
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
{data}ENDSEC;
END-ISO-10303-21;
"
    )
}

/// Mesh the file and return what was reported. Every element must draw, or
/// the count would say nothing about the decoders that mesh them.
fn load(elements: usize, length: &str, angle: &str) -> Vec<String> {
    drain();
    let result = ifc_lite_processing::process_geometry(&file(elements, length, angle));
    let mut drawn: Vec<u32> = result.meshes.iter().map(|mesh| mesh.express_id).collect();
    drawn.sort_unstable();
    drawn.dedup();
    assert_eq!(drawn.len(), elements, "every element draws its arc");
    drain()
}

#[test]
fn a_load_reports_each_unknown_prefix_once_whatever_its_element_count() {
    install();

    for elements in [1, 4, 40] {
        let reports = load(elements, ".BANANA.", ".PAPAYA.");
        assert_eq!(reports.len(), 2, "{elements} elements: {reports:?}");
        for prefix in ["BANANA", "PAPAYA"] {
            let named = format!("Unrecognized SI prefix \"{prefix}\"");
            let count = reports
                .iter()
                .filter(|report| report.contains(&named))
                .count();
            assert_eq!(count, 1, "{elements} elements, {prefix}: {reports:?}");
        }
    }

    // Known prefixes report nothing, in any case.
    for prefix in [".MILLI.", ".milli."] {
        assert_eq!(load(4, prefix, "$"), Vec::<String>::new(), "{prefix}");
    }
}
