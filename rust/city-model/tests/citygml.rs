// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #13091/W05: namespace, source-coordinate and topology invariants.
use ifc_lite_city_model::{parse_citygml, CityError, CityModel, ParseOptions};
use serde_json::{json, Value};
fn document(inner: &str) -> String {
    format!(
        r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml" xmlns:x="http://www.w3.org/1999/xlink"><g:boundedBy><g:Envelope srsName="urn:ogc:def:crs:EPSG::25832" srsDimension="3" axisLabels="E N h" uomLabels="m m m"/></g:boundedBy><c:cityObjectMember><b:Building g:id="building">{inner}</b:Building></c:cityObjectMember></c:CityModel>"#
    )
}
fn polygon(id: &str) -> String {
    format!(
        r#"<g:Polygon g:id="{id}"><g:exterior><g:LinearRing><g:posList>4000000.25 2000000.5 30 4000010.25 2000000.5 30 4000010.25 2000010.5 30 4000000.25 2000010.5 30 4000000.25 2000000.5 30</g:posList></g:LinearRing></g:exterior><g:interior><g:LinearRing><g:pos>4000002.25 2000002.5 30</g:pos><g:pos>4000002.25 2000004.5 30</g:pos><g:pos>4000004.25 2000004.5 30</g:pos><g:pos>4000004.25 2000002.5 30</g:pos><g:pos>4000002.25 2000002.5 30</g:pos></g:LinearRing></g:interior></g:Polygon>"#
    )
}
fn area(m: &ifc_lite_city_model::CityMesh) -> f64 {
    m.indices
        .chunks_exact(3)
        .map(|t| {
            let p = |i: u32| {
                let k = i as usize * 3;
                [m.positions[k] as f64, m.positions[k + 1] as f64]
            };
            let a = p(t[0]);
            let b = p(t[1]);
            let c = p(t[2]);
            ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() * 0.5
        })
        .sum()
}
#[test]
fn issue_13091_citygml_holes_source_origin_inherited_declarations_and_identity() {
    let source=document(&format!("<b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy>",polygon("roof")));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.metadata["format"], "CityGML");
    assert_eq!(
        model.metadata["referenceSystem"],
        "urn:ogc:def:crs:EPSG::25832"
    );
    assert_eq!(model.metadata["axisLabels"], "E N h");
    assert_eq!(model.metadata["uomLabels"], "m m m");
    let f = &model.features[0];
    assert_eq!(f.id, "building");
    assert_eq!(f.origin, [4000000.25, 2000000.5, 30.0]);
    assert!((area(&f.mesh) - 96.0).abs() < 1e-7);
    assert_eq!(f.mesh.parts[0].name, "RoofSurface");
    assert_eq!(
        f.mesh.parts[0].semantic.as_ref().unwrap()["polygonId"],
        "roof"
    );
}
#[test]
fn issue_13091_citygml_local_solid_xlinks_do_not_duplicate_surface_definitions() {
    let body = format!(
        r##"<b:lod2Solid><g:Solid><g:exterior><g:CompositeSurface><g:surfaceMember x:href="#roof"/></g:CompositeSurface></g:exterior></g:Solid></b:lod2Solid><b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy>"##,
        polygon("roof")
    );
    let model = parse_citygml(document(&body).as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert!((area(&model.features[0].mesh) - 96.0).abs() < 1e-7);
}
#[test]
fn issue_13091_citygml_xlink_cycles_remote_missing_and_work_budget_report() {
    let body = r##"<b:lod2MultiSurface><g:MultiSurface g:id="loop"><g:surfaceMember x:href="#loop"/><g:surfaceMember x:href="https://invalid.test/file.gml#x"/><g:surfaceMember x:href="#missing"/></g:MultiSurface></b:lod2MultiSurface>"##;
    let source = document(body);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    for code in ["cyclic_xlink", "remote_xlink", "missing_xlink_target"] {
        assert!(model.diagnostics.iter().any(|d| d.code == code), "{code}");
    }
    let mut options = ParseOptions::default();
    options.limits.max_references = 3;
    assert!(matches!(
        parse_citygml(source.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}
#[test]
fn issue_13091_citygml_namespaces_entities_depth_and_mixed_frames_reject() {
    assert!(parse_citygml(document("").as_bytes(), &ParseOptions::default()).is_ok());
    let dtd = format!(
        "<!DOCTYPE x [<!ENTITY e SYSTEM 'file:///etc/passwd'>]>{}",
        document("")
    );
    assert!(matches!(
        parse_citygml(dtd.as_bytes(), &ParseOptions::default()),
        Err(CityError::Invalid(message)) if message.contains("DTD")
    ));
    for source in [
        "<CityModel/>",
        "<a:CityModel/>",
    ] {
        assert!(parse_citygml(source.as_bytes(), &ParseOptions::default()).is_err());
    }
    let source = document(&format!(
        "<b:lod2MultiSurface><g:MultiSurface>{}</g:MultiSurface></b:lod2MultiSurface>",
        polygon("roof")
    ))
    .replace("<g:Polygon ", "<g:Polygon srsName=\"EPSG:4326\" ");
    assert!(parse_citygml(source.as_bytes(), &ParseOptions::default()).is_err());
    let mut options = ParseOptions::default();
    options.limits.max_nesting = 2;
    assert!(matches!(
        parse_citygml(document("").as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
    options = ParseOptions::default();
    options.limits.max_xml_nodes = 2;
    assert!(matches!(
        parse_citygml(document("").as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}
#[test]
fn issue_13091_citygml_lod_building_parts_and_scalar_properties() {
    let source = document(&format!(
        r#"<g:name>A &amp; B</g:name><b:measuredHeight uom="m">12.5</b:measuredHeight><b:lod1MultiSurface>{}</b:lod1MultiSurface><b:lod2MultiSurface>{}</b:lod2MultiSurface><b:consistsOfBuildingPart><b:BuildingPart g:id="part"><g:name>Wing</g:name></b:BuildingPart></b:consistsOfBuildingPart>"#,
        polygon("low"),
        polygon("high")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features.len(), 2);
    assert_eq!(model.features[0].children, ["part"]);
    assert_eq!(model.features[1].parents, ["building"]);
    assert_eq!(model.features[0].attributes["name"]["value"], "A & B");
    assert_eq!(model.features[0].attributes["measuredHeight"]["uom"], "m");
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert_eq!(
        model.features[0].mesh.parts[0].semantic.as_ref().unwrap()["polygonId"],
        "high"
    );
    assert!(model.features[1].mesh.indices.is_empty());
}
#[test]
fn issue_13091_citygml_unknown_ade_cannot_spoof_geometry() {
    let source = document(&format!(
        r#"<vendor:lod2MultiSurface xmlns:vendor="urn:vendor">{}</vendor:lod2MultiSurface>"#,
        polygon("hidden")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    assert!(model.features[0].mesh.indices.is_empty());
    assert!(model
        .diagnostics
        .iter()
        .any(|d| d.code == "unsupported_ade"));
}
#[test]
fn issue_13091_citygml_pinned_ogc_and_german_sources() {
    let Ok(directory) = std::env::var("CITYGML_SOURCE_DIRECTORY") else {
        eprintln!("SKIP real CityGML sources: set CITYGML_SOURCE_DIRECTORY to the research corpus directory (rights unreviewed; outside pnpm fixtures)");
        return;
    };
    for name in ["building-v1.gml", "building-v2.gml", "building-lod2.gml"] {
        let bytes = std::fs::read(std::path::Path::new(&directory).join(name)).unwrap();
        let model = parse_citygml(&bytes, &ParseOptions::default()).unwrap();
        assert_eq!(model.features.len(), 1);
        assert_eq!(
            model.features[0].mesh.parts.len(),
            7,
            "{name}: solid references must not duplicate definitions"
        );
        let feature = &model.features[0];
        assert!(!feature.mesh.indices.is_empty());
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        for p in feature.mesh.positions.chunks_exact(3) {
            for k in 0..3 {
                let world = feature.origin[k] + p[k] as f64;
                min[k] = min[k].min(world);
                max[k] = max[k].max(world);
            }
        }
        if name == "building-lod2.gml" {
            assert_eq!(min, [458875.0, 5438350.0, 112.0]);
            assert_eq!(max, [458885.0, 5438355.0, 117.0]);
            assert_eq!(
                model.metadata["referenceSystem"],
                "urn:ogc:def:crs,crs:EPSG::25832,crs:EPSG::5783"
            );
            assert!(model
                .diagnostics
                .iter()
                .any(|d| d.code == "unsupported_city_object"));
        } else {
            assert!(model.complete, "{:?}", model.diagnostics);
            assert_eq!(min, [0.0; 3]);
            assert_eq!(max, [6.0, 12.0, 9.0]);
        }
    }
}

#[test]
fn issue_13091_citygml_xlink_lod_is_selected_at_referencing_property() {
    let source = document(&format!(
        r##"<b:lod1MultiSurface><g:MultiSurface><g:surfaceMember x:href="#shared"/></g:MultiSurface></b:lod1MultiSurface><b:lod2MultiSurface>{}</b:lod2MultiSurface>"##,
        polygon("shared")
    ));
    let options = ParseOptions {
        preferred_lod: Some("1".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &options).unwrap();
    assert!(model.complete);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert_eq!(model.features[0].mesh.parts[0].lod.as_deref(), Some("1"));
    assert!((area(&model.features[0].mesh) - 96.0).abs() < 1e-7);
}

#[test]
fn issue_13091_citygml_long_xlink_dag_has_bounded_work_without_recursive_stack() {
    let mut body = String::from("<b:lod2MultiSurface><g:MultiSurface>");
    for i in 0..1000 {
        let next = if i == 999 {
            "roof".to_owned()
        } else {
            format!("node{}", i + 1)
        };
        body.push_str(&format!(r##"<g:surfaceMember g:id="node{i}"><g:surfaceMember x:href="#{next}"/><g:surfaceMember x:href="#{next}"/></g:surfaceMember>"##));
    }
    body.push_str(&polygon("roof"));
    body.push_str("</g:MultiSurface></b:lod2MultiSurface>");
    let source = document(&body);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    let mut limited = ParseOptions::default();
    limited.limits.max_references = 5000;
    assert!(matches!(
        parse_citygml(source.as_bytes(), &limited),
        Err(CityError::Limit(_))
    ));
}

#[test]
fn issue_13091_citygml_unavailable_lod_is_not_a_complete_empty_success() {
    let source = document(&format!(
        "<b:lod2MultiSurface>{}</b:lod2MultiSurface>",
        polygon("roof")
    ));
    let options = ParseOptions {
        preferred_lod: Some("4".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &options).unwrap();
    assert!(!model.complete);
    assert!(model.features[0].mesh.indices.is_empty());
    assert!(model.diagnostics.iter().any(|d| d.code == "missing_lod"));
}

#[test]
fn issue_13863_citygml_unresolved_city_object_member_xlink_marks_incomplete() {
    let source = r##"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:x="http://www.w3.org/1999/xlink"><c:cityObjectMember x:href="#missing-bldg"/></c:CityModel>"##;
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(
        !model.complete,
        "unresolved cityObjectMember xlink:href must report incomplete"
    );
    assert!(
        model
            .diagnostics
            .iter()
            .any(|d| d.code == "unresolved_city_object_member"),
        "expected unresolved_city_object_member diagnostic, got {:?}",
        model.diagnostics
    );
}

/// #14197: an anonymous building took the id of a building that declares it.
#[test]
fn generated_citygml_ids_never_collide_with_declared_ids() {
    let source = r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml"><c:cityObjectMember><b:Building><b:consistsOfBuildingPart><b:BuildingPart g:id="part"/></b:consistsOfBuildingPart></b:Building></c:cityObjectMember><c:cityObjectMember><b:Building g:id="citygml-node-2"/></c:cityObjectMember></c:CityModel>"#;
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    let ids: Vec<_> = model.features.iter().map(|f| f.id.as_str()).collect();
    assert_eq!(ids, ["citygml-node-2_", "part", "citygml-node-2"]);
    assert_eq!(model.features[0].children, ["part"]);
    assert_eq!(model.features[1].parents, ["citygml-node-2_"]);
    assert!(model.features[2].children.is_empty());
}

/// #14197: XML compares namespace names after expanding character references.
#[test]
fn escaped_namespace_declarations_are_the_same_namespace() {
    let source = document(r#"<g:name>Town hall</g:name>"#)
        .replace("citygml/2.0\"", "citygml/2.&#48;\"")
        .replace("opengis.net/gml\"", "opengis.net/&#x67;ml\"");
    assert!(source.contains("&#48;") && source.contains("&#x67;"));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.features[0].id, "building");
    assert_eq!(model.features[0].attributes["name"]["value"], "Town hall");
    let custom = document("").replace("citygml/2.0\"", "citygml/&x;\"");
    assert!(parse_citygml(custom.as_bytes(), &ParseOptions::default()).is_err());
}

/// #14197: a generic attribute may have any name, including ours.
#[test]
fn generic_attributes_never_replace_identity_or_modelled_properties() {
    let generic = |name: &str, value: &str| {
        format!(r#"<n:stringAttribute name="{name}"><n:value>{value}</n:value></n:stringAttribute>"#)
    };
    let source = document(&format!(
        "{}{}{}<g:name>Town hall</g:name>",
        generic("sourceId", "other"),
        generic("name", "nickname"),
        generic("owner", "city")
    ))
    .replace("<c:CityModel ", r#"<c:CityModel xmlns:n="http://www.opengis.net/citygml/generics/2.0" "#);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    let attributes = &model.features[0].attributes;
    assert_eq!(attributes["sourceId"], "building");
    assert_eq!(attributes["generic:sourceId"]["value"], "other");
    assert_eq!(attributes["name"]["value"], "Town hall");
    assert_eq!(attributes["generic:name"]["value"], "nickname");
    assert_eq!(attributes["owner"]["value"], "city");
}

/// #14197: these twelve numbers close as four 3D points and as six 2D ones.
#[test]
fn undeclared_dimension_is_not_guessed_against_two_axis_labels() {
    let ring = "<b:lod2MultiSurface><g:MultiSurface><g:surfaceMember><g:Polygon><g:exterior><g:LinearRing><g:posList>0 0 0 2 1 3 3 3 4 0 0 0</g:posList></g:LinearRing></g:exterior></g:Polygon></g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>";
    let undeclared = document(ring).replace(r#" srsDimension="3""#, "");
    let parts = |source: &str| {
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        (model.features[0].mesh.parts.len(), model.complete)
    };
    assert_eq!(parts(&undeclared), (1, true));
    assert_eq!(parts(&undeclared.replace("E N h", "Lat Long")), (0, false));
}

/// #14197: geometry without a LoD was reported as whichever LoD was asked for.
#[test]
fn geometry_without_a_lod_is_never_given_one() {
    let source = document(&format!(
        "<g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface>",
        polygon("bare")
    ));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.features[0].mesh.parts[0].lod, None);
    let exact = ParseOptions {
        preferred_lod: Some("4".into()),
        ..Default::default()
    };
    let model = parse_citygml(source.as_bytes(), &exact).unwrap();
    assert!(model.features[0].mesh.parts.is_empty());
    assert!(!model.complete);
    assert!(model.diagnostics.iter().any(|d| d.code == "missing_lod"));
}

/// #14197: a child list repeats ids, so a long one multiplies.
#[test]
fn hierarchy_ids_and_diagnostics_count_towards_the_metadata_limit() {
    let mut options = ParseOptions::default();
    options.limits.max_output_metadata_bytes = 30_000;
    let part = "<b:consistsOfBuildingPart><b:BuildingPart/></b:consistsOfBuildingPart>";
    let hierarchy = document(&part.repeat(20)).replace(
        r#"g:id="building""#,
        &format!(r#"g:id="{}""#, "b".repeat(2000)),
    );
    assert!(parse_citygml(hierarchy.as_bytes(), &ParseOptions::default()).is_ok());
    assert!(matches!(
        parse_citygml(hierarchy.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
    let missing = r##"<g:surfaceMember x:href="#missing"/>"##.repeat(40);
    let refused = document(&format!(
        "<b:lod2MultiSurface><g:MultiSurface>{missing}</g:MultiSurface></b:lod2MultiSurface>"
    ))
    .replace(r#"g:id="building""#, &format!(r#"g:id="{}""#, "b".repeat(2000)));
    assert!(parse_citygml(refused.as_bytes(), &ParseOptions::default()).is_ok());
    assert!(matches!(
        parse_citygml(refused.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}

/// #14197: one polygon, once inside a LoD and once outside any. Which one came
/// first decided whether the LoD was kept.
#[test]
fn a_polygon_keeps_its_lod_in_either_order() {
    let bare = r##"<g:MultiSurface><g:surfaceMember x:href="#roof"/></g:MultiSurface>"##;
    let lod = format!(
        "<b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>",
        polygon("roof")
    );
    for inner in [format!("{bare}{lod}"), format!("{lod}{bare}")] {
        for preferred_lod in [None, Some("2".to_owned())] {
            let options = ParseOptions { preferred_lod, ..Default::default() };
            let model = parse_citygml(document(&inner).as_bytes(), &options).unwrap();
            let parts = &model.features[0].mesh.parts;
            assert_eq!(parts.len(), 1);
            assert_eq!(parts[0].lod.as_deref(), Some("2"));
            assert!(model.complete, "{:?}", model.diagnostics);
        }
    }
}

/// #14197: the shared labels are in the metadata twice, and were charged once.
#[test]
fn shared_coordinate_labels_count_each_time_they_are_copied() {
    for label in ["srsName", "axisLabels", "uomLabels"] {
        let source = format!(
            r#"<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:g="http://www.opengis.net/gml"><g:boundedBy><g:Envelope {label}="urn:{}"/></g:boundedBy></c:CityModel>"#,
            "a".repeat(1020)
        );
        let parse = |max_output_metadata_bytes| {
            let mut options = ParseOptions::default();
            options.limits.max_output_metadata_bytes = max_output_metadata_bytes;
            parse_citygml(source.as_bytes(), &options)
        };
        assert!(matches!(parse(1200), Err(CityError::Limit(_))), "{label}");
        assert!(parse(3000).unwrap().complete, "{label}");
    }
}

/// #14197: refusing a preceding surface must not renumber an XLinked roof.
#[test]
fn refused_surface_reserves_one_ordinal_even_when_referenced_twice() {
    let inner = format!(r##"<g:MultiSurface>
        <g:surfaceMember><g:Polygon g:id="empty"/></g:surfaceMember>
        <g:surfaceMember x:href="#empty"/>
        <g:surfaceMember>{}</g:surfaceMember>
        </g:MultiSurface>
        <b:lod2MultiSurface><g:MultiSurface><g:surfaceMember x:href="#roof"/></g:MultiSurface></b:lod2MultiSurface>"##, polygon("roof"));
    let model = parse_citygml(document(&inner).as_bytes(), &ParseOptions::default()).unwrap();
    assert!(!model.complete);
    let parts = &model.features[0].mesh.parts;
    assert_eq!(parts.len(), 1);
    assert_eq!(parts[0].surface_index, 1);
    assert_eq!(parts[0].lod.as_deref(), Some("2"));
}

/// A building with one roof, followed by further members of the city.
fn city(members: &str) -> String {
    document(&format!(
        "<b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>{}</g:surfaceMember></g:MultiSurface></b:lod2MultiSurface>",
        polygon("roof")
    ))
    .replace("</c:CityModel>", &format!("{members}</c:CityModel>"))
}

/// #14048: each tree was a diagnostic of its own, and the 1,001st refused the file.
#[test]
fn buildings_load_beside_any_number_of_unsupported_objects() {
    let tree = r#"<c:cityObjectMember><v:SolitaryVegetationObject xmlns:v="http://www.opengis.net/citygml/vegetation/2.0"/></c:cityObjectMember>"#;
    let road = r#"<c:cityObjectMember><t:Road xmlns:t="http://www.opengis.net/citygml/transportation/2.0"/></c:cityObjectMember>"#;
    let source = city(&format!("{}{road}", tree.repeat(1001)));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.features.len(), 1);
    assert_eq!(model.features[0].mesh.parts.len(), 1);
    assert!(!model.complete);
    let found: Vec<_> = model
        .diagnostics
        .iter()
        .map(|d| (d.code.as_str(), d.message.as_str()))
        .collect();
    assert_eq!(
        found,
        [
            ("unsupported_city_object", "Unsupported CityGML object Road"),
            (
                "unsupported_city_object",
                "Unsupported CityGML object SolitaryVegetationObject (1001 objects)"
            ),
        ]
    );
    // They still count towards the node limit.
    let mut options = ParseOptions::default();
    options.limits.max_xml_nodes = 1000;
    assert!(matches!(
        parse_citygml(source.as_bytes(), &options),
        Err(CityError::Limit(_))
    ));
}

/// #14048: at most 1,000 problems are listed, and the others are counted.
#[test]
fn problems_past_the_listed_ones_are_counted() {
    let parse = |links: usize| {
        let source = city(&r##"<c:cityObjectMember x:href="#gone"/>"##.repeat(links));
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        assert_eq!(model.features[0].mesh.parts.len(), 1);
        assert!(!model.complete);
        model.diagnostics
    };
    let all = parse(1000);
    assert_eq!(all.len(), 1000);
    assert!(all
        .iter()
        .all(|d| d.code == "unresolved_city_object_member"));
    let more = parse(1234);
    assert_eq!(more.len(), 1001);
    assert_eq!(more[1000].code, "diagnostics_not_listed");
    assert_eq!(more[1000].message, "Problems found but not listed: 234");
    // JSON readers get the number without reading the text.
    let written = serde_json::to_value(&more).unwrap();
    assert_eq!(
        written[1000],
        json!({"code": "diagnostics_not_listed", "object_id": null, "message": more[1000].message, "count": 234})
    );
    assert_eq!(
        written[0],
        json!({"code": more[0].code, "object_id": null, "message": more[0].message})
    );
}

/// One building with these generic attributes and properties.
fn attributes(inner: &str) -> (Value, CityModel) {
    let source = document(inner).replace(
        "<c:CityModel ",
        r#"<c:CityModel xmlns:n="http://www.opengis.net/citygml/generics/2.0" "#,
    );
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    (model.features[0].attributes.clone(), model)
}

/// #14048: only the last value of a repeated property was kept.
#[test]
fn repeated_properties_keep_every_value_in_document_order() {
    let (found, model) = attributes(
        r#"<b:function codeSpace="use">1000</b:function><b:usage>shop</b:usage><b:function>1010</b:function><b:function codeSpace="use">1020</b:function><n:stringAttribute name="owner"><n:value>city</n:value></n:stringAttribute><n:intAttribute name="owner"><n:value>7</n:value></n:intAttribute>"#,
    );
    assert!(model.complete, "{:?}", model.diagnostics);
    // The last value stays where a single one is.
    assert_eq!(found["function"]["value"], "1020");
    let earlier = &found["function"]["earlierValues"];
    let earlier: Vec<_> = [0, 1, 2]
        .iter()
        .map(|&i: &usize| json!([earlier[i]["value"], earlier[i]["codeSpace"]]))
        .collect();
    assert_eq!(
        json!(earlier),
        json!([["1000", "use"], ["1010", null], [null, null]])
    );
    assert_eq!(found["owner"]["value"], "7");
    assert_eq!(
        found["owner"]["earlierValues"],
        json!([{"value": "city", "type": "stringAttribute"}])
    );
    // A single value has the record it always had.
    assert_eq!(
        found["usage"],
        json!({"value": "shop", "uom": null, "codeSpace": null, "namespace": "http://www.opengis.net/citygml/building/2.0"})
    );
}

/// #14048: sets of generic attributes and the units of measures were dropped.
#[test]
fn generic_attribute_sets_and_measure_units_are_kept() {
    let (found, model) = attributes(
        r#"<n:measureAttribute name="area"><n:value uom="m2">12.5</n:value></n:measureAttribute><n:genericAttributeSet name="energy" codeSpace="audit"><n:intAttribute name="year"><n:value>2019</n:value></n:intAttribute><n:intAttribute name="year"><n:value>2024</n:value></n:intAttribute><n:genericAttributeSet name="heating"><n:stringAttribute name="fuel"><n:value>gas</n:value></n:stringAttribute></n:genericAttributeSet></n:genericAttributeSet>"#,
    );
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(
        found["area"],
        json!({"value": "12.5", "type": "measureAttribute", "uom": "m2"})
    );
    assert_eq!(
        found["energy"],
        json!({"type": "genericAttributeSet", "codeSpace": "audit", "attributes": {
            "year": {"value": "2024", "type": "intAttribute", "earlierValues": [
                {"value": "2019", "type": "intAttribute"}
            ]},
            "heating": {"type": "genericAttributeSet", "attributes": {
                "fuel": {"value": "gas", "type": "stringAttribute"}
            }}
        }})
    );
}

/// #14048: each value is in the result once.
#[test]
fn each_value_in_nested_sets_is_kept_once() {
    let mut inner =
        r#"<n:stringAttribute name="leaf"><n:value>x</n:value></n:stringAttribute>"#.to_owned();
    for _ in 0..3 {
        inner = format!(
            r#"<n:genericAttributeSet name="set"/><n:genericAttributeSet name="set">{inner}</n:genericAttributeSet>"#
        );
    }
    let (found, model) = attributes(&inner);
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(found.to_string().matches("\"leaf\"").count(), 1);
    assert_eq!(found.to_string().matches("earlierValues").count(), 3);
}

/// #14048: a generic attribute that cannot be stored was dropped silently.
#[test]
fn unusable_generic_attributes_make_the_result_incomplete() {
    let member = r#"<n:intAttribute name="year"><n:value>2024</n:value></n:intAttribute>"#;
    let set = format!(
        "<n:genericAttributeSet>{}</n:genericAttributeSet>",
        member.repeat(20)
    );
    let nested = format!(r#"<n:genericAttributeSet name="outer">{set}</n:genericAttributeSet>"#);
    for (inner, lost) in [
        (
            r#"<n:stringAttribute><n:value>nameless</n:value></n:stringAttribute>"#,
            1,
        ),
        (r#"<n:stringAttribute name="empty"/>"#, 1),
        (
            r#"<n:genericAttributeSet name="set"><n:dateAttribute name="when"/></n:genericAttributeSet>"#,
            1,
        ),
        // A set without a name takes its members with it.
        (set.as_str(), 21),
        (nested.as_str(), 21),
    ] {
        let (_, model) = attributes(inner);
        assert!(!model.complete, "{inner}");
        assert_eq!(model.diagnostics.len(), 1, "{:?}", model.diagnostics);
        assert_eq!(model.diagnostics[0].code, "attribute_refused");
        assert_eq!(model.diagnostics[0].object_id.as_deref(), Some("building"));
        let message = &model.diagnostics[0].message;
        assert!(message.ends_with(&format!(": {lost}")), "{message}");
    }
}

/// #14048: the types come first in the list.
#[test]
fn unsupported_types_are_listed_before_unresolved_members() {
    let link = r##"<c:cityObjectMember x:href="#gone"/>"##;
    let road = r#"<c:cityObjectMember><t:Road xmlns:t="http://www.opengis.net/citygml/transportation/2.0"/></c:cityObjectMember>"#;
    let source = city(&format!("{}{road}", link.repeat(1000)));
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    let codes: Vec<_> = model.diagnostics.iter().map(|d| d.code.as_str()).collect();
    assert_eq!(codes[0], "unsupported_city_object");
    assert_eq!(codes[1], "unresolved_city_object_member");
    assert_eq!(codes.last(), Some(&"diagnostics_not_listed"));
}

/// #14048: every kept value counts once, at any depth of sets.
#[test]
fn kept_values_count_towards_the_metadata_limit() {
    let value = format!("<n:value>{}</n:value>", "x".repeat(100));
    let mut inner = format!(
        r#"<n:stringAttribute name="a">{}</n:stringAttribute>"#,
        value.repeat(100)
    );
    for _ in 0..3 {
        inner = format!(r#"<n:genericAttributeSet name="s">{inner}</n:genericAttributeSet>"#);
    }
    let source = document(&inner).replace(
        "<c:CityModel ",
        r#"<c:CityModel xmlns:n="http://www.opengis.net/citygml/generics/2.0" "#,
    );
    let parse = |max_output_metadata_bytes| {
        let mut options = ParseOptions::default();
        options.limits.max_output_metadata_bytes = max_output_metadata_bytes;
        parse_citygml(source.as_bytes(), &options)
    };
    assert!(matches!(parse(10_000), Err(CityError::Limit(_))));
    assert!(parse(30_000).unwrap().complete);
}

/// #14048: the reference limit covers geometry input.
#[test]
fn the_reference_limit_covers_geometry_input() {
    let member = |member: &str| {
        format!(
            "<b:lod2MultiSurface><g:MultiSurface>{member}</g:MultiSurface></b:lod2MultiSurface>"
        )
    };
    let surface = |text: &str| {
        member(&format!("<g:surfaceMember><g:Polygon><g:exterior><g:LinearRing><g:posList>{text}</g:posList></g:LinearRing></g:exterior></g:Polygon></g:surfaceMember>"))
    };
    let name = "a".repeat(5120);
    let link = member(&format!(r##"<g:surfaceMember x:href="#{name}"/>"##));
    for inner in [surface(&"1 ".repeat(100)), surface(&name), link] {
        let source = document(&inner);
        let parse = |max_references| {
            let mut options = ParseOptions::default();
            options.limits.max_references = max_references;
            parse_citygml(source.as_bytes(), &options)
        };
        assert!(matches!(parse(20), Err(CityError::Limit(_))));
        assert!(parse(1000).is_ok());
    }
}

/// #14048: GML's own member properties can hold city objects too.
#[test]
fn unsupported_objects_in_gml_feature_members_are_reported() {
    let road = r#"<t:Road xmlns:t="http://www.opengis.net/citygml/transportation/2.0"/>"#;
    for (name, objects, message) in [
        ("featureMember", 1, "Unsupported CityGML object Road"),
        (
            "featureMembers",
            2,
            "Unsupported CityGML object Road (2 objects)",
        ),
    ] {
        let source = city(&format!("<g:{name}>{}</g:{name}>", road.repeat(objects)));
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        assert!(!model.complete, "{name}");
        assert_eq!(model.features.len(), 1);
        assert_eq!(model.diagnostics.len(), 1, "{:?}", model.diagnostics);
        assert_eq!(model.diagnostics[0].message, message);
    }
    let source = city(r##"<g:featureMember x:href="#gone"/>"##);
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert_eq!(model.diagnostics[0].code, "unresolved_city_object_member");
    // A building there is read as anywhere else.
    let source = city("<g:featureMember><b:Building/></g:featureMember>");
    let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
    assert!(model.complete, "{:?}", model.diagnostics);
    assert_eq!(model.features.len(), 2);
}

/// #14048: a member may name a building that stands elsewhere in the file.
#[test]
fn a_member_linked_to_a_loaded_building_is_resolved() {
    let annex = r#"<c:cityObjectMember><b:Building g:id="annex"/></c:cityObjectMember>"#;
    for name in ["c:cityObjectMember", "g:featureMember"] {
        let source = city(&format!(r##"<{name} x:href="#annex"/>{annex}"##));
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        assert!(model.complete, "{name}: {:?}", model.diagnostics);
        assert_eq!(model.features.len(), 2);
        // Anything else that it names is still reported.
        let source = city(&format!(r##"<{name} x:href="#roof"/>{annex}"##));
        let model = parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap();
        assert_eq!(model.diagnostics.len(), 1, "{:?}", model.diagnostics);
        assert_eq!(model.diagnostics[0].code, "unresolved_city_object_member");
    }
}

/// #14048: these two are GML features, but not city objects.
#[test]
fn addresses_and_appearances_in_gml_feature_members_are_no_city_objects() {
    let parse = |inner: &str| {
        let source = city(&format!("<g:featureMember>{inner}</g:featureMember>"));
        parse_citygml(source.as_bytes(), &ParseOptions::default()).unwrap()
    };
    let model = parse("<c:Address/>");
    assert!(model.complete, "{:?}", model.diagnostics);
    let model = parse(r#"<a:Appearance xmlns:a="http://www.opengis.net/citygml/appearance/2.0"/>"#);
    assert!(!model.complete);
    let codes: Vec<_> = model.diagnostics.iter().map(|d| d.code.as_str()).collect();
    assert_eq!(codes, ["unsupported_appearance"]);
}
