// SPDX-License-Identifier: MPL-2.0
//! The test models of #16102 and what a full production load shows of them.
#![allow(dead_code)] // each test file uses a part of it
use ifc_lite_geometry::TessellationQuality;
use ifc_lite_processing::{process, MeshData, ProcessingRequest, ProcessingResult};
use ifc_lite_testkit::mesh::signed_volume;

pub const LEVELS: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

/// The viewer, the CLI and the console lines look for exactly this name.
pub const LENGTH_ON_LINE: &str = "length in mm of a sectioned solid on its line";

/// Beam #25 whose body is solid #15 along line #3, with the 2 x 1 section #10 at
/// each station, every record written as in the twelve beams of the Viadotto. All lengths are in metres here, and written with 1 or 1000 units per metre.
pub fn beam_in(per_metre: f64, line: &[[f64; 3]], stations: &[f64]) -> String {
    let refs = |from: usize, n: usize| (0..n).map(|i| format!("#{}", from + i)).collect::<Vec<_>>().join(",");
    let mut data = String::new();
    for (i, point) in line.iter().enumerate() {
        let [x, y, z] = point.map(|v| v * per_metre);
        data += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));\n", 1000 + i);
    }
    for (i, station) in stations.iter().enumerate() {
        let (point, place) = (2000 + i, 3000 + i);
        data += &format!(
            "#{point}=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({:?}),$,$,$,#3);\n\
             #{place}=IFCAXIS2PLACEMENTLINEAR(#{point},$,$);\n",
            station * per_metre
        );
    }
    data += &closed_profile(10, &SQUARE.map(|corner| corner.map(|v| v * per_metre)));
    let prefix = if per_metre == 1.0 { "$" } else { ".MILLI." };
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n{data}\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #3=IFCPOLYLINE(({}));\n\
         #4=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n\
         #5=IFCUNITASSIGNMENT((#4));\n\
         #6=IFCPROJECT('project---------------',$,'P',$,$,$,$,(#21),#5);\n\
         #15=IFCSECTIONEDSOLIDHORIZONTAL(#3,({}),({}));\n\
         #20=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#20,$);\n\
         #22=IFCLOCALPLACEMENT($,#20);\n\
         #23=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15));\n\
         #24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
         #25=IFCBEAM('beam-with-solid-------',$,'Beam',$,$,#22,#24,$,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n",
        refs(1000, line.len()),
        vec!["#10"; stations.len()].join(","),
        refs(3000, stations.len()),
    )
}

pub fn beam(line: &[[f64; 3]], stations: &[f64]) -> String {
    beam_in(1.0, line, stations)
}

/// The 100 m beam along X with sections at 0 and 110 m.
pub fn overrun() -> String {
    beam(&[[0.; 3], [100., 0., 0.]], &[0., 110.])
}

/// `source` with `records` added.
pub fn with(source: &str, records: &str) -> String {
    source.replacen("DATA;\n", &format!("DATA;\n{records}\n"), 1)
}

/// `source` with `old` replaced, which must be there once.
pub fn changed(source: &str, old: &str, new: &str) -> String {
    assert_eq!(source.matches(old).count(), 1, "{old}");
    source.replace(old, new)
}

/// [`overrun`] with sections `first` and `second`.
pub fn between(first: u32, second: u32, records: &str) -> String {
    changed(&with(&overrun(), records), "#3,(#10,#10)", &format!("#3,(#{first},#{second})"))
}

/// `LENGTH_ON_LINE` entries of a load: the product, the drawn and the authored length in mm.
pub fn lengths(result: &ProcessingResult) -> Vec<(Option<u32>, u32, u64)> {
    let entries = result.stats.geometry_diagnostics.iter().flat_map(|d| &d.budget_refusals);
    entries.filter(|e| e.budget == LENGTH_ON_LINE).map(|e| (e.product_id, e.limit, e.reached)).collect()
}

pub fn load(source: &str, level: TessellationQuality) -> ProcessingResult {
    process(source.as_bytes(), &ProcessingRequest::full_pass().quality(level), &mut ())
}

pub fn meshes_of(result: &ProcessingResult, product: u32) -> Vec<&MeshData> {
    result.meshes.iter().filter(|m| m.express_id == product && !m.indices.is_empty()).collect()
}

/// Beam #25 is drawn at every level with the volume `want` in m3, facing outwards,
/// and its two lengths in mm are reported.
pub fn assert_drawn(source: &str, want: f64, report: (u32, u64), case: &str) {
    for level in LEVELS {
        let result = load(source, level);
        let meshes = meshes_of(&result, 25);
        assert_eq!(meshes.len(), 1, "{case}, {level:?}: one mesh");
        // The first attempt of the session draws it: the later ones lose the item and its colour.
        assert_eq!(meshes[0].geometry_item_id, Some(15), "{case}, {level:?}");
        let volume = signed_volume(&meshes[0].positions, &meshes[0].indices);
        assert!((volume - want).abs() < 1e-3 * want, "{case}, {level:?}: {volume} m3, not {want}");
        assert_eq!(lengths(&result), [(Some(25), report.0, report.1)], "{case}, {level:?}");
    }
}

/// Beam #25 is not drawn at any level. It is counted as left out, and not as shortened.
pub fn assert_refused(source: &str, case: &str) {
    for level in LEVELS {
        let result = load(source, level);
        assert!(meshes_of(&result, 25).is_empty(), "{case}, {level:?}: drawn");
        assert!(lengths(&result).is_empty(), "{case}, {level:?}: reported as drawn");
        let dropped = result.stats.geometry_diagnostics.as_ref().map_or(0, |d| d.total_unsupported_items);
        assert!(dropped > 0, "{case}, {level:?}: nothing says that it is missing");
    }
}

/// An IfcIndexedPolyCurve `id + 1` round the corners `points`, and its point list
/// `id + 2`. Each edge is a segment of its own.
pub fn outline(id: u32, points: &[[f64; 2]]) -> String {
    let list: Vec<_> = points.iter().map(|[x, y]| format!("({x:?},{y:?})")).collect();
    let edges: Vec<_> = (1..=points.len()).map(|i| format!("IFCLINEINDEX(({i},{}))", i % points.len() + 1)).collect();
    format!("#{}=IFCCARTESIANPOINTLIST2D(({}),$);\n#{}=IFCINDEXEDPOLYCURVE(#{},({}),$);\n",
        id + 2, list.join(","), id + 1, id + 2, edges.join(","))
}

/// Section `id` with the corners `points`, as the twelve beams write one: a derived
/// profile that moves nothing, of the [`outline`]. Its records are `id` followed by 0000 to 0007.
pub fn closed_profile(id: u32, points: &[[f64; 2]]) -> String {
    let of = id * 10_000;
    format!(
        "{}#{id}=IFCDERIVEDPROFILEDEF(.AREA.,$,#{of},#{id}0004,$);\n\
         #{of}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,'Diaphragm',#{id}0001);\n\
         #{id}0004=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#{id}0005,#{id}0006,#{id}0007,$);\n\
         #{id}0005=IFCDIRECTION((1.,0.));\n\
         #{id}0006=IFCDIRECTION((0.,1.));\n\
         #{id}0007=IFCCARTESIANPOINT((0.,0.));\n",
        outline(of, points)
    )
}

/// [`between`] for a line of its own.
pub fn section_on(line: &[[f64; 3]], stations: &[f64], records: &str) -> String {
    changed(&with(&beam(line, stations), records), "#3,(#10,#10)", "#3,(#80,#80)")
}

/// The corners of the 2 x 1 rectangle of [`beam`], clockwise like those of the twelve beams.
pub const SQUARE: [[f64; 2]; 4] = [[1., 0.5], [1., -0.5], [-1., -0.5], [-1., 0.5]];

/// A regular polygon with `n` corners and radius 1.
pub fn circle(n: usize) -> Vec<[f64; 2]> {
    let angle = |i: usize| std::f64::consts::TAU * i as f64 / n as f64;
    (0..n).map(|i| [angle(i).cos(), angle(i).sin()]).collect()
}
