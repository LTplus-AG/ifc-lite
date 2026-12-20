/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! #14048 (packet B199): TIN source parser and profile semantics. Each test
//! names the behaviour it pins. The `..._still_parse` tests are guards that
//! pass with or without the fix; every other test failed before its fix.

use ifc_lite_landxml::{
    parse_landxml_pipe_networks_with_cancel, parse_landxml_plan_with_cancel,
    parse_landxml_tin_with_cancel, LandXmlDiagnosticCode, LandXmlError, LandXmlLimits,
    LandXmlPlanLimits, LandXmlRenderState, LandXmlSurfaceKind, LandXmlTinDocument,
    LANDXML_12_NAMESPACE,
};

fn parse(xml: &str) -> Result<LandXmlTinDocument, LandXmlError> {
    parse_landxml_tin_with_cancel(xml.as_bytes(), &LandXmlLimits::default(), None)
}

fn surface_document(surface: &str) -> String {
    format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces>{surface}</Surfaces></LandXML>"#
    )
}

fn cross_section_document(surface: &str) -> String {
    format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter"/></Units><Alignments><Alignment name="A" length="300" staStart="100"><CoordGeom/><CrossSects><CrossSect sta="140">{surface}</CrossSect></CrossSects></Alignment></Alignments></LandXML>"#
    )
}

fn refusal(xml: &str) -> LandXmlError {
    match parse(xml) {
        Ok(_) => panic!("expected a refusal"),
        Err(error) => error,
    }
}

const TIN_POINTS: &str = r#"<Pnts><P id="1">0 0 0</P><P id="2">0 1 0</P><P id="3">1 0 0</P></Pnts><Faces><F>1 2 3</F></Faces>"#;

/// A stray `bndType` on a `Breakline` used to replace its `brkType`, so a
/// standard breakline read as `outer` (and a faceless TIN refused it as an
/// unsupported breakline). Each overlay now reads its own attribute.
#[test]
fn overlay_kind_reads_the_elements_own_subtype_attribute() -> Result<(), LandXmlError> {
    let parsed = parse(&surface_document(&format!(
        r#"<Surface name="s"><Definition surfType="TIN">{TIN_POINTS}<Breaklines><Breakline bndType="outer" brkType="standard"><PntList3D>0 0 0 1 1 0</PntList3D></Breakline></Breaklines><Contours><Contour bndType="outer" contType="minor"><PntList3D>0 0 0 1 1 0</PntList3D></Contour></Contours></Definition></Surface>"#
    )))?;
    let surface = &parsed.surfaces[0];
    assert_eq!(surface.breaklines[0].kind.as_deref(), Some("standard"));
    assert_eq!(surface.contours[0].kind.as_deref(), Some("minor"));
    Ok(())
}

/// The schema lets a `Surface` repeat `Definition` (`maxOccurs="3"` on its
/// choice). A later one used to retype the surface and replace the first's
/// properties while the geometry stayed, so `TIN` then `GRID` turned a
/// rendered TIN into a preserved GRID described by the second's attributes.
/// Now only that surface is degraded: typed `Other`, not rendered, the first
/// definition's properties kept, a warning naming the count. The rest of the
/// document still loads.
#[test]
fn a_surface_with_several_definitions_degrades_alone() -> Result<(), LandXmlError> {
    let grid = r#"<Definition surfType="GRID" area="2"/>"#;
    let tin = |area: u8, first_id: u8| {
        let (a, b, c) = (first_id, first_id + 1, first_id + 2);
        format!(
            r#"<Definition surfType="TIN" area="{area}"><Pnts><P id="{a}">0 0 0</P><P id="{b}">0 1 0</P><P id="{c}">1 0 0</P></Pnts><Faces><F>{a} {b} {c}</F></Faces></Definition>"#
        )
    };
    let cases = [
        ("grid then TIN", format!("{grid}{}", tin(1, 1)), 3, "2"),
        ("TIN then TIN", format!("{}{}", tin(1, 1), tin(3, 4)), 6, "1"),
        ("TIN then grid", format!("{}{grid}", tin(1, 1)), 3, "1"),
    ];
    for (label, definitions, points, first_area) in cases {
        let parsed = parse(&format!(
            r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="before"><Definition surfType="TIN">{TIN_POINTS}</Definition></Surface><Surface name="ambiguous">{definitions}</Surface><Surface name="after"><Definition surfType="TIN">{TIN_POINTS}</Definition></Surface></Surfaces><Alignments><Alignment name="A" length="300" staStart="100"><CoordGeom/></Alignment></Alignments></LandXML>"#
        ))?;
        let [before, ambiguous, after] = parsed.surfaces.as_slice() else {
            panic!("{label}: expected three surfaces, got {}", parsed.surfaces.len());
        };
        for neighbour in [before, after] {
            assert_eq!(neighbour.kind, LandXmlSurfaceKind::Tin, "{label}");
            assert_eq!(neighbour.render_state, LandXmlRenderState::Rendered, "{label}");
        }
        assert_eq!(parsed.alignments.len(), 1, "{label}");
        assert_eq!(ambiguous.kind, LandXmlSurfaceKind::Other, "{label}");
        assert_eq!(ambiguous.render_state, LandXmlRenderState::Unsupported, "{label}");
        assert_eq!(ambiguous.points.len(), points, "{label}: TIN source points are kept");
        assert_eq!(
            ambiguous.definition_properties.get("area").map(String::as_str),
            Some(first_area),
            "{label}: the first Definition's properties are kept"
        );
        assert!(
            parsed
                .warnings
                .iter()
                .any(|warning| warning.contains("\"ambiguous\" has 2 Definition elements")),
            "{label}: {:?}",
            parsed.warnings
        );
        assert!(parsed.capabilities.renderable_tin, "{label}");
    }
    Ok(())
}

/// One `Definition` per surface, across surfaces, is still the normal case.
#[test]
fn one_definition_per_surface_still_parses() -> Result<(), LandXmlError> {
    let parsed = parse(&surface_document(&format!(
        r#"<Surface name="a"><Definition surfType="TIN">{TIN_POINTS}</Definition></Surface><Surface name="b"><Definition surfType="GRID"/></Surface>"#
    )))?;
    assert_eq!(parsed.surfaces[0].kind, LandXmlSurfaceKind::Tin);
    assert_eq!(parsed.surfaces[0].render_state, LandXmlRenderState::Rendered);
    assert_eq!(parsed.surfaces[1].kind, LandXmlSurfaceKind::Grid);
    Ok(())
}

/// Only `xmlns` and `xmlns:*` declare a namespace. An attribute that merely
/// starts with those letters is producer data and used to be dropped.
#[test]
fn retained_properties_keep_attributes_that_only_start_with_xmlns() -> Result<(), LandXmlError> {
    let parsed = parse(&surface_document(&format!(
        r#"<Surface name="s" xmlnsTag="kept" xmlns:v="urn:vendor"><Definition surfType="TIN" xmlnsRev="3">{TIN_POINTS}</Definition></Surface>"#
    )))?;
    let surface = &parsed.surfaces[0];
    assert_eq!(surface.properties.get("xmlnsTag").map(String::as_str), Some("kept"));
    assert!(!surface.properties.contains_key("xmlns:v"));
    assert_eq!(
        surface.definition_properties.get("xmlnsRev").map(String::as_str),
        Some("3")
    );
    Ok(())
}

/// The pipe family used the same `starts_with("xmlns")` filter.
#[test]
fn pipe_properties_keep_attributes_that_only_start_with_xmlns() {
    let xml = format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter"/></Units><PipeNetworks><PipeNetwork name="n" pipeNetType="storm" xmlnsTag="kept" xmlns:r="urn:r"><Structs><Struct name="A"><Center>0 0 0</Center><CircStruct diameter="1"/></Struct><Struct name="B"><Center>0 1 0</Center><CircStruct diameter="1"/></Struct></Structs><Pipes><Pipe name="P" refStart="A" refEnd="B"><CircPipe diameter="1"/></Pipe></Pipes></PipeNetwork></PipeNetworks></LandXML>"#
    );
    let document =
        parse_landxml_pipe_networks_with_cancel(xml.as_bytes(), &LandXmlLimits::default(), None)
            .expect("pipes");
    let json = serde_json::to_string(&document).expect("json");
    assert!(json.contains(r#""xmlnsTag":"kept""#), "{json}");
    assert!(!json.contains("xmlns:"), "{json}");
}

/// The plan family used the same `starts_with("xmlns")` filter.
#[test]
fn plan_properties_keep_attributes_that_only_start_with_xmlns() {
    let xml = format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter"/></Units><PlanFeatures><PlanFeature name="f" xmlnsTag="kept" xmlns:v="urn:v"/></PlanFeatures></LandXML>"#
    );
    let parsed = parse_landxml_plan_with_cancel(xml.as_bytes(), &LandXmlPlanLimits::default(), None)
        .expect("plan");
    let properties = &parsed.plan_features[0].properties;
    assert_eq!(properties.get("xmlnsTag").map(String::as_str), Some("kept"));
    assert!(!properties.contains_key("xmlns:v"));
}

/// A sampled `CrossSectSurf` is identified by its name. A blank one used to
/// be accepted although an absent one is refused, unlike every other
/// required name the parser reads.
#[test]
fn a_blank_sampled_cross_section_surface_name_is_refused() {
    for name in ["", "   "] {
        let error = refusal(&cross_section_document(&format!(
            r#"<CrossSectSurf name="{name}"><PntList2D>-5 19 0 20</PntList2D></CrossSectSurf>"#
        )));
        assert_eq!(error.code, LandXmlDiagnosticCode::InvalidSemantic);
        assert!(error.message.contains("CrossSectSurf is missing name"), "{}", error.message);
    }
}

/// A blank `pntRef` names no point, so it cannot stand in for coordinates:
/// it used to yield a retained point with neither.
#[test]
fn a_blank_point_reference_without_coordinates_is_refused() {
    for reference in ["", "  "] {
        let error = refusal(&cross_section_document(&format!(
            r#"<DesignCrossSectSurf name="d"><CrossSectPnt pntRef="{reference}"/></DesignCrossSectSurf>"#
        )));
        assert_eq!(error.code, LandXmlDiagnosticCode::InvalidSemantic);
        assert!(
            error.message.contains("requires coordinates or pntRef"),
            "{}",
            error.message
        );
    }
}

/// Coordinates split on XML (ASCII) whitespace, so a lone `&#xA0;` is a
/// non-numeric coordinate, as it is in every other numeric capture, not an
/// empty point that the `pntRef` then silently stood in for.
#[test]
fn non_ascii_whitespace_is_not_an_empty_cross_section_point() {
    let error = refusal(&cross_section_document(
        r#"<DesignCrossSectSurf name="d"><CrossSectPnt pntRef="p1">&#xA0;</CrossSectPnt></DesignCrossSectSurf>"#,
    ));
    assert_eq!(error.code, LandXmlDiagnosticCode::InvalidSemantic);
    assert!(error.message.contains("station/offset"), "{}", error.message);
}

/// The reference-only and coordinate forms are unchanged.
#[test]
fn reference_only_and_coordinate_cross_section_points_still_parse() -> Result<(), LandXmlError> {
    let parsed = parse(&cross_section_document(
        r#"<DesignCrossSectSurf name="d"><CrossSectPnt pntRef="p1"> </CrossSectPnt><CrossSectPnt pntRef="">-4 20</CrossSectPnt></DesignCrossSectSurf><CrossSectSurf name="ground"><PntList2D>-5 19 0 20</PntList2D></CrossSectSurf>"#,
    ))?;
    let points = &parsed.cross_section_surfaces[0].points;
    assert_eq!(points[0].pnt_ref.as_deref(), Some("p1"));
    assert_eq!(points[0].offset, None);
    assert_eq!(points[1].pnt_ref.as_deref(), Some(""));
    assert_eq!(points[1].offset, Some(-4.0));
    assert_eq!(parsed.cross_section_surfaces[1].name.as_deref(), Some("ground"));
    Ok(())
}
