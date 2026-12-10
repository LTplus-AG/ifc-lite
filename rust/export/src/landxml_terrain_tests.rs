// SPDX-License-Identifier: MPL-2.0
//! Tests for [`super`] (IFC terrain → LandXML). Split out under the house
//! pattern (AGENTS.md: a sibling `<name>_tests.rs` wired with `#[cfg(test)]
//! #[path]`), so the module stays under the 400-line rule.
//!
//! Expected coordinates are worked by hand from the authored numbers, and the
//! output is read back through ifc-lite's own LandXML parser rather than
//! string-matched, so an N/E swap or a dropped transform fails as numbers.

use super::{try_export_landxml_terrain, LandXmlLinearUnit, LandXmlTerrainExport, LandXmlTerrainOptions};
use ifc_lite_landxml::{parse_landxml_tin, LandXmlTinDocument};

/// A Bonsai-shaped IFC4X3 terrain (the bonsai-topo control fixture's layout),
/// each slot replaceable so one test changes one fact.
struct Model {
    unit: &'static str,
    wcs: &'static str,
    placement: &'static str,
    map_unit: &'static str,
    conversion: &'static str,
    face_set: &'static str,
    context: &'static str,
    product: &'static str,
    extra: &'static str,
}

const DEFAULT: Model = Model {
    unit: "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)",
    wcs: "#3",
    placement: "#3",
    map_unit: "#21",
    conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,1.)",
    face_set: "IFCTRIANGULATEDFACESET(#14,$,.T.,((1,2,5),(2,4,5),(4,3,5),(3,1,5)),$)",
    context: "#5",
    product: "IFCGEOGRAPHICELEMENT('0Terrain00000000000001',$,'Ground',$,$,#9,#17,$,.TERRAIN.)",
    extra: "",
};

impl Model {
    fn step(&self) -> String {
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
#1=IFCPROJECT('0Project00000000000001',$,'Survey site',$,$,$,$,(#5),#8);\n\
#2=IFCCARTESIANPOINT((0.,0.,0.));\n#3=IFCAXIS2PLACEMENT3D(#2,$,$);\n#4=IFCDIRECTION((0.,1.));\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,{wcs},#4);\n#6={unit};\n\
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n#8=IFCUNITASSIGNMENT((#6,#7));\n#9=IFCLOCALPLACEMENT($,{placement});\n\
#12=IFCPROJECTEDCRS('EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM',{map_unit});\n#13={conversion};\n\
#14=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(20.,0.,1.),(0.,20.,2.),(20.,20.,3.),(10.,10.,1.5)));\n#15={face_set};\n\
#16=IFCSHAPEREPRESENTATION({context},'Body','Tessellation',(#15));\n#17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));\n#18={product};\n\
#20=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#22=IFCCONVERSIONBASEDUNIT(#23,.LENGTHUNIT.,'FOOT',#24);\n#23=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#24=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#21);\n\
{extra}ENDSEC;\nEND-ISO-10303-21;\n",
            wcs = self.wcs, unit = self.unit, placement = self.placement, map_unit = self.map_unit,
            conversion = self.conversion, face_set = self.face_set, context = self.context,
            product = self.product, extra = self.extra,
        )
    }
}

fn options() -> LandXmlTerrainOptions {
    LandXmlTerrainOptions::new("2026-10-14", "12:00:00")
}

fn export(model: &Model, ids: &[u32]) -> Result<LandXmlTerrainExport, String> {
    try_export_landxml_terrain(model.step().as_bytes(), ids, &options()).map_err(|error| error.to_string())
}

fn refusal(model: &Model, ids: &[u32]) -> String {
    let error = export(model, ids).expect_err("export must refuse");
    assert!(error.starts_with("TERRAIN_REFUSED: "), "{error}");
    error
}

fn read_back(export: &LandXmlTerrainExport) -> LandXmlTinDocument {
    parse_landxml_tin(export.xml.as_bytes()).expect("ifc-lite reads its own LandXML back")
}

/// `(northing, easting, elevation)` and 1-based faces of surface `index`.
fn tin(document: &LandXmlTinDocument, index: usize) -> (Vec<[f64; 3]>, Vec<[usize; 3]>) {
    let surface = &document.surfaces[index];
    let points = surface.points.iter().map(|p| [p.northing, p.easting, p.elevation]).collect();
    let faces = surface.faces.iter().map(|face| face.clone().map(|id| id.parse().expect("numeric point id"))).collect();
    (points, faces)
}

#[test]
fn writes_authored_tin_as_northing_easting_elevation_in_the_map_crs() {
    let export = export(&DEFAULT, &[18]).expect("terrain exports");
    let document = read_back(&export);
    assert_eq!(document.version, "1.2");
    let units = document.units.as_ref().expect("units declared");
    assert_eq!((units.linear_scale_to_meters, units.elevation_scale_to_meters), (1.0, 1.0));
    let crs = document.coordinate_system.as_ref().expect("CRS written");
    assert_eq!(crs.epsg_code.as_deref(), Some("3006"));
    assert_eq!(crs.vertical_datum.as_deref(), Some("EPSG:5613"));
    let (points, faces) = tin(&document, 0);
    assert_eq!(points, vec![
        [6_400_000.0, 500_000.0, 100.0],
        [6_400_000.0, 500_020.0, 101.0],
        [6_400_020.0, 500_000.0, 102.0],
        [6_400_020.0, 500_020.0, 103.0],
        [6_400_010.0, 500_010.0, 101.5],
    ]);
    assert_eq!(faces, vec![[1, 2, 5], [2, 4, 5], [4, 3, 5], [3, 1, 5]]);
    assert_eq!(document.surfaces[0].name, "Ground");
    assert_eq!((export.crs_name.as_str(), export.surfaces[0].points, export.surfaces[0].faces), ("EPSG:3006", 5, 4));
    assert_eq!(export.surfaces[0].global_id.as_deref(), Some("0Terrain00000000000001"));
}

#[test]
fn composes_product_placement_then_map_rotation() {
    // Placement moves the TIN by (100, 50, 2); the map x-axis points north
    // (abscissa 0, ordinate 1), so local +x is +N and local +y is -E.
    let model = Model {
        placement: "#30",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,0.,1.,1.)",
        extra: "#30=IFCAXIS2PLACEMENT3D(#31,$,$);\n#31=IFCCARTESIANPOINT((100.,50.,2.));\n",
        ..DEFAULT
    };
    let (points, _) = tin(&read_back(&export(&model, &[18]).unwrap()), 0);
    // Vertex 2, local (20, 0, 1) → placed (120, 50, 3).
    assert_eq!(points[1], [6_400_120.0, 499_950.0, 103.0]);
}

#[test]
fn applies_combined_scale_from_project_to_map_units() {
    let model = Model {
        unit: "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,0.001)",
        ..DEFAULT
    };
    let (points, _) = tin(&read_back(&export(&model, &[18]).unwrap()), 0);
    assert_eq!(points[1], [6_400_000.0, 500_000.02, 100.001]);
}

#[test]
fn omitted_map_unit_is_the_project_unit_and_is_written_in_metres() {
    // Feet throughout: Eastings/Northings are feet too, and LandXML gets metres.
    let model = Model {
        unit: "IFCCONVERSIONBASEDUNIT(#23,.LENGTHUNIT.,'FOOT',#24)",
        map_unit: "$",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,$)",
        ..DEFAULT
    };
    let (points, _) = tin(&read_back(&export(&model, &[18]).unwrap()), 0);
    assert_eq!(points[1], [1_950_720.0, 152_406.096, 30.7848]);
}

#[test]
fn resolves_the_conversion_through_the_body_subcontext() {
    let export = export(&Model { context: "#20", ..DEFAULT }, &[18]).expect("subcontext resolves to its parent");
    assert_eq!(tin(&read_back(&export), 0).0[4], [6_400_010.0, 500_010.0, 101.5]);
}

#[test]
fn resolves_pn_index_before_writing_faces() {
    let model = Model { face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),(5,2,4))", ..DEFAULT };
    let (points, faces) = tin(&read_back(&export(&model, &[18]).unwrap()), 0);
    assert_eq!(points, vec![[6_400_010.0, 500_010.0, 101.5], [6_400_000.0, 500_020.0, 101.0], [6_400_020.0, 500_020.0, 103.0]]);
    assert_eq!(faces, vec![[1, 2, 3]]);
}

#[test]
fn accepts_a_tin_without_flags_set_and_refuses_one_with() {
    let plain = "IFCTRIANGULATEDIRREGULARNETWORK(#14,$,.F.,((1,2,5),(2,4,5),(4,3,5),(3,1,5)),$,(0))";
    assert_eq!(export(&Model { face_set: plain, ..DEFAULT }, &[18]).unwrap().surfaces[0].faces, 4);
    let flagged = "IFCTRIANGULATEDIRREGULARNETWORK(#14,$,.F.,((1,2,5),(2,4,5),(4,3,5),(3,1,5)),$,(0,1,0,0))";
    assert!(refusal(&Model { face_set: flagged, ..DEFAULT }, &[18]).contains("sets Flags"));
}

#[test]
fn writes_one_surface_per_selected_terrain_with_unique_names() {
    let model = Model {
        extra: "#40=IFCGEOGRAPHICELEMENT('0Terrain00000000000002',$,'Ground',$,$,#9,#17,$,.TERRAIN.);\n",
        ..DEFAULT
    };
    let export = export(&model, &[18, 40, 18]).unwrap();
    let names: Vec<_> = read_back(&export).surfaces.iter().map(|s| s.name.clone()).collect();
    assert_eq!(names, ["Ground", "Ground (2)"]);
}

#[test]
fn refuses_what_is_not_a_triangulated_terrain() {
    let wall = Model { product: "IFCWALL('0Wall000000000000000001',$,'Wall',$,$,#9,#17,$,$)", ..DEFAULT };
    assert!(refusal(&wall, &[18]).contains("IfcWall"));
    let polygonal = Model {
        face_set: "IFCPOLYGONALFACESET(#14,$,(#41),$)",
        extra: "#41=IFCINDEXEDPOLYGONALFACE((1,2,5));\n",
        ..DEFAULT
    };
    assert!(refusal(&polygonal, &[18]).contains("no IfcTriangulatedFaceSet"));
    assert!(refusal(&DEFAULT, &[]).contains("no terrain is selected"));
    assert!(refusal(&DEFAULT, &[999]).contains("#999 does not exist"));
}

#[test]
fn refuses_faces_that_are_not_three_distinct_points() {
    let repeated = Model { face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,2)),$)", ..DEFAULT };
    assert!(refusal(&repeated, &[18]).contains("three distinct"));
    // Distinct indices, but PnIndex points two of them at one coordinate.
    let collapsed = Model { face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),(1,2,1))", ..DEFAULT };
    assert!(refusal(&collapsed, &[18]).contains("degenerate"));
    let dangling = Model { face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,6)),$)", ..DEFAULT };
    assert!(refusal(&dangling, &[18]).contains("three distinct, existing"));
}

#[test]
fn refuses_missing_or_ambiguous_georeferencing() {
    let none = Model { conversion: "IFCCARTESIANPOINT((0.,0.,0.))", ..DEFAULT };
    assert!(refusal(&none, &[18]).contains("no IfcMapConversion"));
    let two = Model { extra: "#42=IFCMAPCONVERSION(#5,#12,0.,0.,0.,1.,0.,1.);\n", ..DEFAULT };
    assert!(refusal(&two, &[18]).contains("2 IfcMapConversion"));
    let unscaled = Model {
        unit: "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,$)",
        ..DEFAULT
    };
    assert!(refusal(&unscaled, &[18]).contains("omits Scale"));
    let zero_scale = Model { conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,0.)", ..DEFAULT };
    assert!(refusal(&zero_scale, &[18]).contains("Scale must be positive"));
    let shifted = Model {
        wcs: "#43",
        extra: "#43=IFCAXIS2PLACEMENT3D(#44,$,$);\n#44=IFCCARTESIANPOINT((10.,0.,0.));\n",
        ..DEFAULT
    };
    assert!(refusal(&shifted, &[18]).contains("non-identity WorldCoordinateSystem"));
}

/// DEFAULT's IfcProjectedCRS #12, all seven attributes.
const AUTHORED_CRS: &str = "'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM',#21";

/// DEFAULT with #18's CRS replaced by `first`, plus a second terrain #55
/// authored in its own context whose IfcProjectedCRS #51 is `second`, and
/// `extra` entities.
fn two_terrains(first: &str, second: &str, extra: &str) -> String {
    let terrain = format!("#50=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n\
#51=IFCPROJECTEDCRS({second});\n#52=IFCMAPCONVERSION(#50,#51,0.,0.,0.,1.,0.,1.);\n\
#53=IFCSHAPEREPRESENTATION(#50,'Body','Tessellation',(#15));\n#54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));\n\
#55=IFCGEOGRAPHICELEMENT('0Terrain00000000000003',$,'Other',$,$,#9,#54,$,.TERRAIN.);\n{extra}");
    // DEFAULT's own (empty) `extra` slot sits before ENDSEC.
    DEFAULT.step().replace(AUTHORED_CRS, first).replace("ENDSEC;\nEND-ISO", &format!("{terrain}ENDSEC;\nEND-ISO"))
}

fn refusal_in_both_orders(step: &str) -> [String; 2] {
    [[18, 55], [55, 18]].map(|order| {
        let error = try_export_landxml_terrain(step.as_bytes(), &order, &options()).expect_err("export must refuse").to_string();
        assert!(error.starts_with("TERRAIN_REFUSED: ") && error.contains("one LandXML file carries one coordinate system"), "{error}");
        assert!(error.contains("#18") && error.contains("#55"), "names both terrains: {error}");
        error
    })
}

/// The same Name in another UTM zone is another coordinate system: merging
/// the two would place one terrain a zone away (deferred from #12200).
#[test]
fn refuses_terrains_whose_crs_differs_only_in_map_zone() {
    let zone = |zone: &str| format!("'WGS 84 / UTM','UTM','WGS84','EGM2008','UTM','{zone}',#21");
    let step = two_terrains(&zone("32N"), &zone("33N"), "");
    let [forward, backward] = refusal_in_both_orders(&step);
    assert!(forward.contains("IfcProjectedCRS.MapZone is '32N' on #18 and '33N' on #55"), "{forward}");
    assert!(backward.contains("IfcProjectedCRS.MapZone is '33N' on #55 and '32N' on #18"), "{backward}");
}

/// A compound CRS stated in Description with another height code is another
/// vertical reference, even with the same Name and datums (deferred from #12200).
#[test]
fn refuses_compound_crs_that_differ_only_in_the_height_code() {
    let compound = |code: &str| format!("'CH1903+ / LV95','{code}','CH1903+','LN02',$,$,#21");
    let step = two_terrains(&compound("EPSG:2056+5728"), &compound("EPSG:2056+5703"), "");
    let [forward, _] = refusal_in_both_orders(&step);
    assert!(forward.contains("IfcProjectedCRS.Description is 'EPSG:2056+5728' on #18 and 'EPSG:2056+5703' on #55"), "{forward}");
    // The other compound spellings are read too.
    for (first, second) in [
        ("EPSG:2056+EPSG:5728", "EPSG:2056+EPSG:5703"),
        ("urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728", "urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5703"),
        ("urn:ogc:def:crs,crs:EPSG:9.9.1:2056,crs:EPSG:9.9.1:5728", "EPSG:2056+5703"),
    ] {
        refusal_in_both_orders(&two_terrains(&compound(first), &compound(second), ""));
    }
    // Spelled differently, the same compound is one CRS.
    for second in ["epsg: 2056 + 5728", "EPSG:2056+EPSG:5728", "urn:ogc:def:crs,crs:EPSG::2056,crs:EPSG::5728"] {
        let same = two_terrains(&compound("EPSG:2056+5728"), &compound(second), "");
        assert_eq!(try_export_landxml_terrain(same.as_bytes(), &[18, 55], &options()).unwrap_or_else(|reason| panic!("{second}: {reason}")).surfaces.len(), 2);
    }
}

/// Agreement through a Description is not transitive: with no compound on
/// one terrain and two different compounds on the others, every pair is
/// compared, so the order of the selection does not matter (CodeRabbit).
#[test]
fn refuses_differing_compounds_whichever_terrain_comes_first() {
    let described = |description: &str| format!("'EPSG:3006',{description},'SWEREF99','EPSG:5613','Transverse Mercator','TM',#21");
    let third = format!("#60=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#3,$);\n\
#61=IFCPROJECTEDCRS({});\n#62=IFCMAPCONVERSION(#60,#61,0.,0.,0.,1.,0.,1.);\n\
#63=IFCSHAPEREPRESENTATION(#60,'Body','Tessellation',(#15));\n#64=IFCPRODUCTDEFINITIONSHAPE($,$,(#63));\n\
#65=IFCGEOGRAPHICELEMENT('0Terrain00000000000004',$,'Third',$,$,#9,#64,$,.TERRAIN.);\n", described("'EPSG:3006+5703'"));
    let step = two_terrains(&described("$"), &described("'EPSG:3006+5613'"), &third);
    for order in [[18, 55, 65], [18, 65, 55], [55, 18, 65], [55, 65, 18], [65, 18, 55], [65, 55, 18]] {
        let error = try_export_landxml_terrain(step.as_bytes(), &order, &options()).expect_err("differing compounds refuse").to_string();
        assert!(error.contains("IfcProjectedCRS.Description") && error.contains("#55") && error.contains("#65"), "{order:?}: {error}");
    }
}

/// Description is free text: a remark, a blank, or a compound stated on one
/// side only is not a different coordinate system.
#[test]
fn a_description_that_states_no_conflicting_compound_merges() {
    let described = |description: &str| format!("'EPSG:3006',{description},'SWEREF99','EPSG:5613','Transverse Mercator','TM',#21");
    for (first, second) in [
        ("'SWEREF99 TM'", "'another description'"),
        ("'SWEREF99 TM'", "$"),
        ("'EPSG:3006+5613'", "'SWEREF99 TM'"),
        ("'EPSG:3006+5613'", "$"),
    ] {
        let step = two_terrains(&described(first), &described(second), "");
        for order in [[18, 55], [55, 18]] {
            let written = try_export_landxml_terrain(step.as_bytes(), &order, &options()).unwrap_or_else(|reason| panic!("{first} / {second} {order:?}: {reason}"));
            assert_eq!(read_back(&written).surfaces.len(), 2);
        }
    }
}

/// Every attribute of the declaration takes part, each named in the refusal.
#[test]
fn refuses_terrains_whose_crs_declarations_differ_in_any_attribute() {
    for (second, extra, expected) in [
        ("'EPSG:3008','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM',#21", "", "IfcProjectedCRS.Name is 'EPSG:3006' on #18 and 'EPSG:3008' on #55"),
        ("'EPSG:3006','SWEREF99 TM','ETRS89','EPSG:5613','Transverse Mercator','TM',#21", "", "IfcProjectedCRS.GeodeticDatum is 'SWEREF99' on #18 and 'ETRS89' on #55"),
        ("'EPSG:3006','SWEREF99 TM','SWEREF99',$,'Transverse Mercator','TM',#21", "", "IfcProjectedCRS.VerticalDatum is 'EPSG:5613' on #18 and unset on #55"),
        ("'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','EPSG','TM',#21", "", "IfcProjectedCRS.MapProjection is 'Transverse Mercator' on #18 and 'EPSG' on #55"),
        ("'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','3008',#21", "", "IfcProjectedCRS.MapZone is 'TM' on #18 and '3008' on #55"),
        ("'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM',#22", "", "IfcProjectedCRS.MapUnit is 1 m on #18 and 0.3048 m on #55"),
        (AUTHORED_CRS, "#56=IFCWELLKNOWNTEXT('PROJCRS[\"SWEREF99 TM\"]',#51);\n", "IfcWellKnownText.WellKnownText is unset on #18 and set on #55"),
        (AUTHORED_CRS, "#56=IFCWELLKNOWNTEXT('PROJCRS[\"SWEREF99 TM\"]',#51);\n#57=IFCWELLKNOWNTEXT('PROJCRS[\"other\"]',#12);\n", "the IfcWellKnownText.WellKnownText of the target CRS differs between #18 and #55"),
    ] {
        let [forward, _] = refusal_in_both_orders(&two_terrains(AUTHORED_CRS, second, extra));
        assert!(forward.contains(expected), "{second}: {forward}");
    }
}

/// Two IfcProjectedCRS entities declaring the same CRS attribute for attribute
/// are one coordinate system, merged in either order, and `epsgCode` still
/// follows the Name alone (#12200: the CRS resolver is CityJSON's).
#[test]
fn identical_crs_declarations_merge_into_one_file() {
    let wkt = "#56=IFCWELLKNOWNTEXT('PROJCRS[\"SWEREF99 TM\"]',#12);\n#57=IFCWELLKNOWNTEXT('PROJCRS[\"SWEREF99 TM\"]',#51);\n";
    for extra in ["", wkt] {
        let step = two_terrains(AUTHORED_CRS, AUTHORED_CRS, extra);
        for order in [[18, 55], [55, 18]] {
            let written = try_export_landxml_terrain(step.as_bytes(), &order, &options()).unwrap_or_else(|reason| panic!("{order:?}: {reason}"));
            let document = read_back(&written);
            assert_eq!(document.surfaces.len(), 2);
            assert_eq!(document.coordinate_system.expect("CRS written").epsg_code.as_deref(), Some("3006"), "{order:?}");
        }
    }
}

/// The map conversions are not part of the coordinate system: each terrain's
/// own is applied before writing, so one CRS with two conversions merges.
#[test]
fn one_crs_with_different_map_conversions_merges() {
    let step = two_terrains(AUTHORED_CRS, AUTHORED_CRS, "")
        .replace("#52=IFCMAPCONVERSION(#50,#51,0.,0.,0.,1.,0.,1.)", "#52=IFCMAPCONVERSION(#50,#51,500100.,6400200.,100.,1.,0.,1.)");
    let document = read_back(&try_export_landxml_terrain(step.as_bytes(), &[18, 55], &options()).expect("one CRS merges"));
    // Vertex 1 is local (0, 0, 0): #18 at its conversion's origin, #55 at its own.
    assert_eq!((tin(&document, 0).0[0], tin(&document, 1).0[0]), ([6_400_000.0, 500_000.0, 100.0], [6_400_200.0, 500_100.0, 100.0]));
}

/// #7604 / #12200: a non-EPSG CRS name, its datums and its map conversion are
/// written exactly as on main, with no `epsgCode` read from elsewhere: the
/// viewer's LandXML -> IFC import names a CRS `EPSG:<epsgCode>`, so an
/// invented code would rename it on the round trip. `CH1903+ / LV95` is an
/// EPSG CRS name CityJSON reads as 2056; LandXML must not.
#[test]
fn a_non_epsg_crs_is_written_as_on_main_without_an_epsg_code() {
    let authored = "'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM'";
    for (crs, record) in [
        ("'CH1903+ / LV95',$,'CH1903+','LN02',$,$", r#"<CoordinateSystem name="CH1903+ / LV95" horizontalDatum="CH1903+" verticalDatum="LN02"/>"#),
        ("'CH1903+ / LV95',$,$,$,$,$", r#"<CoordinateSystem name="CH1903+ / LV95"/>"#),
        ("'NC83','NAD83 North Carolina State Plane, Meter','NAD83','NAVD88','EPSG','32119'", r#"<CoordinateSystem name="NC83" horizontalDatum="NAD83" verticalDatum="NAVD88"/>"#),
    ] {
        let content = DEFAULT.step().replace(authored, crs);
        assert!(content.contains(crs));
        let written = try_export_landxml_terrain(content.as_bytes(), &[18], &options()).expect("terrain exports");
        assert!(written.xml.contains(record), "{crs}: {}", written.xml);
        // The map conversion (500000 E, 6400000 N, 100 m) is applied as on main.
        assert_eq!(tin(&read_back(&written), 0).0[0], [6_400_000.0, 500_000.0, 100.0], "{crs}");
    }
}

/// The bonsai-topo control pair: the same synthetic terrain authored as IFC4X3
/// and as LandXML 1.2 by the same producer. Exporting the IFC must reproduce
/// the LandXML's TIN point for point and face for face.
#[test]
fn bonsai_control_terrain_matches_its_landxml_twin() {
    let ifc = fixture_or_skip!("landxml/federation/bonsai-topo-control-v1/terrain.ifc");
    let twin = fixture_or_skip!("landxml/federation/bonsai-topo-control-v1/terrain.xml");
    let export = try_export_landxml_terrain(&ifc, &[18], &options()).expect("Bonsai terrain exports");
    let ours = read_back(&export);
    let theirs = parse_landxml_tin(&twin).expect("twin parses");
    assert_eq!(tin(&ours, 0), tin(&theirs, 0));
    let (ours_crs, theirs_crs) = (ours.coordinate_system.unwrap(), theirs.coordinate_system.unwrap());
    assert_eq!((ours_crs.epsg_code, ours_crs.vertical_datum), (theirs_crs.epsg_code, theirs_crs.vertical_datum));
}

#[test]
fn writes_metres_at_micrometre_resolution_without_float_noise() {
    use super::number;
    assert_eq!(number(5_516_087.398_800_001, 6), "5516087.3988");
    assert_eq!(number(-0.000_000_1, 6), "0");
    assert_eq!(number(100.0, 6), "100");
    assert_eq!(number(-12.5, 6), "-12.5");
    assert_eq!(number(1e-6, 6), "0.000001");
    assert_eq!(number(101.4996, 3), "101.5");
    assert_eq!(number(-0.4, 0), "0");
    assert_eq!(number(1234.5678, 0), "1235");
}

/// Coordinates of surface 0 converted back to metres with the units the
/// document declares, as any LandXML reader would.
fn metres(export: &LandXmlTerrainExport) -> Vec<[f64; 3]> {
    let document = read_back(export);
    let units = document.units.clone().expect("units declared");
    tin(&document, 0).0.into_iter()
        .map(|[n, e, z]| [n * units.linear_scale_to_meters, e * units.linear_scale_to_meters, z * units.elevation_scale_to_meters])
        .collect()
}

fn assert_close(actual: &[[f64; 3]], expected: &[[f64; 3]], tolerance: f64) {
    assert_eq!(actual.len(), expected.len());
    for (a, e) in actual.iter().zip(expected) {
        for axis in 0..3 {
            assert!((a[axis] - e[axis]).abs() <= tolerance, "{a:?} vs {e:?}");
        }
    }
}

#[test]
fn writes_feet_that_read_back_to_the_same_metres() {
    let reference = metres(&export(&DEFAULT, &[18]).unwrap());
    for (unit, linear, linear_scale) in [
        (LandXmlLinearUnit::InternationalFoot, "foot", 0.3048),
        (LandXmlLinearUnit::UsSurveyFoot, "USSurveyFoot", 1200.0 / 3937.0),
    ] {
        let mut options = options();
        options.linear_unit = unit;
        let export = try_export_landxml_terrain(DEFAULT.step().as_bytes(), &[18], &options).unwrap();
        let units = read_back(&export).units.expect("units declared");
        // Elevations are international feet either way: LandXML 1.2 has no
        // US-survey-foot elevation unit, and both are declared.
        assert_eq!((units.linear_unit.as_str(), units.elevation_unit.as_str()), (linear, "feet"));
        assert_eq!((units.linear_scale_to_meters, units.elevation_scale_to_meters), (linear_scale, 0.3048));
        // Six decimals of a foot is ~0.3 micrometres.
        assert_close(&metres(&export), &reference, 1e-6);
    }
}

#[test]
fn rounds_to_the_requested_precision() {
    let mut options = options();
    options.decimals = 3;
    let model = Model {
        unit: "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,0.001)",
        // Vertex 2 lands at E 500000.0204, N 6400000.0004 (0.4 mm below a mm step).
        face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,5)),$)",
        extra: "",
        ..DEFAULT
    };
    let step = model.step().replace("(20.,0.,1.)", "(20.4,0.4,1.)");
    let export = try_export_landxml_terrain(step.as_bytes(), &[18], &options).unwrap();
    assert!(export.xml.contains("<P id=\"2\">6400000 500000.02 100.001</P>"), "{}", export.xml);
    options.decimals = 10;
    let error = try_export_landxml_terrain(step.as_bytes(), &[18], &options).unwrap_err().to_string();
    assert!(error.contains("outside 0 to 9"), "{error}");
}

#[test]
fn surface_names_override_the_ifc_name_and_stay_unique() {
    let model = Model {
        extra: "#40=IFCGEOGRAPHICELEMENT('0Terrain00000000000002',$,'Ground',$,$,#9,#17,$,.TERRAIN.);\n",
        ..DEFAULT
    };
    let mut options = options();
    options.surface_names.insert(18, "  Existing ground  ".into());
    options.surface_names.insert(40, "Existing ground".into());
    let export = try_export_landxml_terrain(model.step().as_bytes(), &[18, 40], &options).unwrap();
    let names: Vec<_> = read_back(&export).surfaces.iter().map(|s| s.name.clone()).collect();
    assert_eq!(names, ["Existing ground", "Existing ground (2)"]);
    options.surface_names.insert(18, "   ".into());
    let export = try_export_landxml_terrain(model.step().as_bytes(), &[18], &options).unwrap();
    assert_eq!(export.surfaces[0].name, "Ground", "a blank override keeps the IFC name");
}

#[test]
fn refuses_a_precision_that_collapses_a_face() {
    // A sub-millimetre triangle: valid as authored and at 6 decimals, but its
    // three corners all round to one point at 3.
    let step = Model {
        unit: "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)",
        conversion: "IFCMAPCONVERSION(#5,#12,500000.,6400000.,100.,1.,0.,0.001)",
        face_set: "IFCTRIANGULATEDFACESET(#14,$,.F.,((1,2,3)),$)",
        ..DEFAULT
    }.step().replace("((0.,0.,0.),(20.,0.,1.),(0.,20.,2.),(20.,20.,3.),(10.,10.,1.5))", "((0.,0.,0.),(0.4,0.,0.),(0.,0.4,0.))");
    let mut options = options();
    assert!(try_export_landxml_terrain(step.as_bytes(), &[18], &options).is_ok());
    options.decimals = 3;
    let error = try_export_landxml_terrain(step.as_bytes(), &[18], &options).unwrap_err().to_string();
    assert!(error.contains("face 1 of #18 collapses onto a line or point at 3 decimal places"), "{error}");
}

/// `epsgCode` is written only when the Name is `EPSG:<n>` itself, as on main:
/// a code in MapZone, a URN, a compound Name or a Description is not read.
#[test]
fn epsg_code_is_written_only_when_the_name_is_an_epsg_code() {
    let authored = "'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','Transverse Mercator','TM'";
    for (crs, code) in [
        ("'EPSG:3006','SWEREF99 TM','SWEREF99','EPSG:5613','EPSG','3008'", Some("3006")),
        ("'SWEREF','SWEREF99 TM','SWEREF99','EPSG:5613','EPSG','3006'", None),
        ("'urn:ogc:def:crs:EPSG::3006','SWEREF99 TM','SWEREF99','EPSG:5613',$,$", None),
        ("'EPSG:3006+5613','SWEREF99 TM','SWEREF99',$,$,$", None),
        ("'SWEREF','EPSG:3008','SWEREF99','EPSG:5613',$,$", None),
    ] {
        let content = DEFAULT.step().replace(authored, crs);
        assert!(content.contains(crs));
        let export = try_export_landxml_terrain(content.as_bytes(), &[18], &options()).expect("terrain exports");
        let written = read_back(&export).coordinate_system.expect("CRS written");
        assert_eq!(written.epsg_code.as_deref(), code, "{crs}");
    }
}
