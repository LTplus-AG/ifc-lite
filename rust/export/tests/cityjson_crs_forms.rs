// SPDX-License-Identifier: MPL-2.0
//! CityJSON `referenceSystem` for the `IfcProjectedCRS` forms #12200
//! deferred, through the public `try_export_cityjson`: a UTM zone written
//! only in a long `MapProjection`, a WKT repeating its own identifier,
//! MapProjection and MapZone naming different UTM zones, and a compound URN
//! after other text in `Name`. The resolver's table tests live in
//! `src/crs_epsg_tests.rs`.
#![cfg(feature = "cityjson")]

use ifc_lite_export::{try_export_cityjson, CityJsonExport, CityJsonOptions};

/// One building with one 10 x 4 x 3 m wall, and `crs` (the attributes of
/// `IFCPROJECTEDCRS` before its map unit) with an optional WKT on it.
fn export(crs: &str, wkt: Option<&str>) -> CityJsonExport {
    let wkt = wkt.map(|w| format!("#93=IFCWELLKNOWNTEXT('{w}',#90);\n")).unwrap_or_default();
    let ifc = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCUNITASSIGNMENT((#1));\n#3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n\
#7=IFCPROJECT('0Prj0000000000000000P1',$,'Demo',$,$,$,$,(#5),#2);\n\
#90=IFCPROJECTEDCRS({crs},#1);\n#92=IFCMAPCONVERSION(#5,#90,500000.,5200000.,400.,$,$,$);\n{wkt}\
#20=IFCDIRECTION((0.,0.,1.));\n#30=IFCLOCALPLACEMENT($,#4);\n#31=IFCLOCALPLACEMENT(#30,#4);\n#32=IFCLOCALPLACEMENT(#31,#4);\n\
#40=IFCSITE('0Sit0000000000000000S1',$,'Site',$,$,#30,$,$,.ELEMENT.,$,$,$,$,$);\n\
#41=IFCBUILDING('0Bld0000000000000000B1',$,'Main',$,$,#31,$,$,.ELEMENT.,$,$,$);\n\
#42=IFCBUILDINGSTOREY('0Sty0000000000000000T1',$,'Ground',$,$,#32,$,$,.ELEMENT.,0.);\n\
#100=IFCCARTESIANPOINT((0.,0.));\n#101=IFCCARTESIANPOINT((10.,0.));\n#102=IFCCARTESIANPOINT((10.,4.));\n#103=IFCCARTESIANPOINT((0.,4.));\n\
#104=IFCPOLYLINE((#100,#101,#102,#103,#100));\n#105=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#104);\n#106=IFCEXTRUDEDAREASOLID(#105,#4,#20,3.);\n\
#107=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#106));\n#108=IFCPRODUCTDEFINITIONSHAPE($,$,(#107));\n\
#50=IFCWALL('0Wal0000000000000000W1',$,'Wall',$,$,#32,#108,$,.SOLIDWALL.);\n\
#60=IFCRELAGGREGATES('0Rel0000000000000000A1',$,$,$,#7,(#40));\n#61=IFCRELAGGREGATES('0Rel0000000000000000A2',$,$,$,#40,(#41));\n\
#62=IFCRELAGGREGATES('0Rel0000000000000000A3',$,$,$,#41,(#42));\n#64=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel0000000000000000C1',$,$,$,(#50),#42);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
    );
    try_export_cityjson(ifc.as_bytes(), &CityJsonOptions::default()).unwrap_or_else(|refusal| panic!("{crs}: {refusal:?}"))
}

fn epsg(code: u32) -> Option<String> {
    Some(format!("https://www.opengis.net/def/crs/EPSG/0/{code}"))
}

fn warned(out: &CityJsonExport, text: &str) -> bool {
    out.warnings.iter().any(|w| w.contains(text))
}

#[test]
fn a_utm_zone_written_only_in_a_long_map_projection_resolves() {
    let out = export("'Site grid',$,'WGS 84',$,'Universal Transverse Mercator zone 32N',$", None);
    assert_eq!(out.reference_system, epsg(32632), "{:?}", out.warnings);
}

#[test]
fn a_wkt_repeating_its_own_identifier_resolves() {
    let out = export("'Site grid',$,$,$,$,$", Some("PROJCRS[\"CH1903+ / LV95\",ID[\"EPSG\",2056],ID[\"EPSG\",2056,9]]"));
    assert_eq!(out.reference_system, epsg(2056), "{:?}", out.warnings);
    // Different identifiers are still refused.
    let out = export("'Site grid',$,$,$,$,$", Some("PROJCRS[\"x\",ID[\"EPSG\",2056],ID[\"EPSG\",21781]]"));
    assert_eq!(out.reference_system, None);
    assert!(warned(&out, "several top-level identifiers"), "{:?}", out.warnings);
}

#[test]
fn map_projection_and_map_zone_naming_different_utm_zones_leave_the_export_local() {
    let out = export("'Site grid',$,'WGS 84',$,'UTM zone 33N','32N'", None);
    assert_eq!(out.reference_system, None);
    assert!(warned(&out, "conflicting EPSG codes"), "{:?}", out.warnings);
    // A Name code still wins, and the warning names both zones' codes.
    let out = export("'EPSG:32632',$,'WGS 84',$,'UTM zone 33N','32N'", None);
    assert_eq!(out.reference_system, epsg(32632));
    assert!(warned(&out, "EPSG:32633"), "{:?}", out.warnings);
}

#[test]
fn a_compound_urn_after_other_text_in_name_says_why_it_is_not_read() {
    let out = export("'was urn:ogc:def:crs,crs:EPSG::21781,crs:EPSG::5728',$,$,$,$,$", None);
    assert_eq!(out.reference_system, None);
    assert!(warned(&out, "compound URN after other text"), "{:?}", out.warnings);
}
