// SPDX-License-Identifier: MPL-2.0
//! #12564, as `schema-converter-georef-psets.test.ts`: IfcProjectedCRS and IfcMapConversion downgrade to the two ePSet property sets.
use crate::step::{export_step_with_diagnostics, StepOptions};
use ifc_lite_core::{EntityDecoder, EntityScanner, GeoRefExtractor, GeoReference, IfcType};

fn model(schema: &str, data: &str) -> String {
    format!("ISO-10303-21;HEADER;FILE_SCHEMA(('{schema}'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;")
}
fn to(schema: &str) -> StepOptions {
    StepOptions {
        schema: Some(schema.into()),
        ..StepOptions::default()
    }
}
fn down(source: &str) -> Result<(String, Vec<String>), String> {
    export_step_with_diagnostics(source.as_bytes(), &to("IFC2X3"))
        .map(|(out, _, warnings)| (out, warnings))
        .map_err(|e| e.to_string())
}
fn records<'a>(out: &'a str, kind: &str) -> Vec<&'a str> {
    out.lines()
        .filter(|l| {
            l.split_once('=')
                .is_some_and(|(_, rest)| rest.starts_with(&format!("{kind}(")))
        })
        .collect()
}
fn property<'a>(out: &'a str, name: &str) -> Option<&'a str> {
    out.lines()
        .find(|l| l.contains(&format!("IFCPROPERTYSINGLEVALUE('{name}',")))
}
fn set_names(out: &str) -> Vec<String> {
    records(out, "IFCPROPERTYSET")
        .iter()
        .filter_map(|l| {
            l.split(",'")
                .nth(1)
                .and_then(|s| s.split('\'').next())
                .map(str::to_string)
        })
        .collect()
}
fn read(text: &str) -> Option<GeoReference> {
    let mut scanner = EntityScanner::new(text);
    let mut types = Vec::new();
    while let Some((id, name, _, _)) = scanner.next_entity() {
        types.push((id, IfcType::from_str(name)));
    }
    let mut decoder = EntityDecoder::new(text);
    GeoRefExtractor::extract(&mut decoder, &types).unwrap()
}

const BASE: &str = "#2=IFCOWNERHISTORY(#5,#6,$,.ADDED.,$,$,$,0);
#3=IFCPERSON($,'A',$,$,$,$,$,$);
#4=IFCORGANIZATION($,'O',$,$,$);
#5=IFCPERSONANDORGANIZATION(#3,#4,$);
#6=IFCAPPLICATION(#4,'1','App','A');
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#14));
#9=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCAXIS2PLACEMENT3D(#9,$,$);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#10,$);
#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#2,'P',$,$,$,$,(#11),#8);";
const CRS: &str = "#12=IFCPROJECTEDCRS('EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7);";
const MAP: &str = "#13=IFCMAPCONVERSION(#11,#12,2600000.5,1200000.25,540.,0.8660254,0.5,1.0001);";
fn ifc4() -> String {
    format!("{BASE}\n{CRS}\n{MAP}")
}

#[test]
fn the_georeference_is_written_as_the_two_epset_property_sets_12564() {
    let (out, warnings) = down(&model("IFC4", &ifc4())).unwrap();
    assert!(
        !out.contains("IFCPROJECTEDCRS") && !out.contains("IFCMAPCONVERSION"),
        "{out}"
    );
    assert_eq!(
        set_names(&out),
        ["ePSet_ProjectedCRS", "ePSet_MapConversion"]
    );
    let rels = records(&out, "IFCRELDEFINESBYPROPERTIES");
    assert_eq!(rels.len(), 2);
    for rel in rels {
        assert!(rel.contains(",#2,$,$,(#1),#"), "{rel}");
    }
    for set in records(&out, "IFCPROPERTYSET") {
        assert!(set.contains(",#2,'ePSet_"), "{set}");
    }
    assert!(warnings.iter().any(|w| w.contains("written as the ePSet_ProjectedCRS and ePSet_MapConversion property sets of IfcProject #1")), "{warnings:?}");
    for (name, value) in [
        ("Name", "IFCLABEL('EPSG:2056')"),
        ("Description", "IFCTEXT('Swiss LV95')"),
        ("GeodeticDatum", "IFCLABEL('CH1903+')"),
        ("VerticalDatum", "IFCLABEL('LN02')"),
        ("MapProjection", "IFCLABEL('Transverse Mercator')"),
        ("MapZone", "IFCLABEL('Zone 1')"),
        ("MapUnit", "IFCLABEL('METRE')"),
        ("Eastings", "IFCLENGTHMEASURE(2600000.5)"),
        ("Northings", "IFCLENGTHMEASURE(1200000.25)"),
        ("OrthogonalHeight", "IFCLENGTHMEASURE(540.)"),
        ("XAxisAbscissa", "IFCREAL(0.8660254)"),
        ("XAxisOrdinate", "IFCREAL(0.5)"),
        ("Scale", "IFCREAL(1.0001)"),
    ] {
        assert!(
            property(&out, name).is_some_and(|l| l.contains(value)),
            "{name}: {:?}",
            property(&out, name)
        );
    }
    assert_eq!(
        down(&model("IFC4", &ifc4())).unwrap().0,
        out,
        "deterministic"
    );
}

#[test]
fn the_reader_takes_the_converted_file_for_the_same_georeference_12564() {
    let source = model("IFC4", &ifc4());
    let (out, _) = down(&source).unwrap();
    let (before, after) = (read(&source).unwrap(), read(&out).unwrap());
    for (name, a, b) in [
        ("eastings", before.eastings, after.eastings),
        ("northings", before.northings, after.northings),
        (
            "orthogonal_height",
            before.orthogonal_height,
            after.orthogonal_height,
        ),
        (
            "x_axis_abscissa",
            before.x_axis_abscissa,
            after.x_axis_abscissa,
        ),
        (
            "x_axis_ordinate",
            before.x_axis_ordinate,
            after.x_axis_ordinate,
        ),
        ("scale", before.scale, after.scale),
        (
            "map_unit_scale",
            before.map_unit_scale.unwrap_or(1.),
            after.map_unit_scale.unwrap_or(1.),
        ),
    ] {
        assert_eq!(a, b, "{name}");
    }
    assert_eq!(
        (before.crs_name.as_deref(), before.map_zone.as_deref()),
        (after.crs_name.as_deref(), after.map_zone.as_deref())
    );
    assert_eq!(after.crs_name.as_deref(), Some("EPSG:2056"));
}

#[test]
fn a_map_unit_other_than_the_project_unit_is_carried_as_its_label_12564() {
    let source = model("IFC4", &ifc4().replace("'Zone 1',#7)", "'Zone 1',#14)"));
    let (out, _) = down(&source).unwrap();
    assert!(property(&out, "MapUnit").is_some_and(|l| l.contains("IFCLABEL('MILLIMETRE')")));
    assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.001));
}

#[test]
fn a_scaled_conversion_keeps_its_factors_12564() {
    let scaled = ifc4().replace(MAP, "#13=IFCMAPCONVERSIONSCALED(#11,#12,2600000.5,1200000.25,540.,0.8660254,0.5,1.0001,1.5,2.5,3.5);");
    let (out, _) = down(&model("IFC4X3", &scaled)).unwrap();
    assert!(!out.contains("IFCPROJECTEDCRS") && !out.contains("IFCMAPCONVERSION"));
    assert_eq!(
        set_names(&out),
        ["ePSet_ProjectedCRS", "ePSet_MapConversionScaled"]
    );
    assert!(property(&out, "FactorX").is_some_and(|l| l.contains("IFCREAL(1.5)")));
    assert!(property(&out, "FactorZ").is_some_and(|l| l.contains("IFCREAL(3.5)")));
    assert_eq!(read(&out).unwrap().eastings, 2600000.5);
}

#[test]
fn a_crs_alone_round_trips_and_leaves_unset_values_out_12564() {
    let bare = ifc4().replace(MAP, "").replace(
        "'EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7",
        "'EPSG:2056',$,$,$,$,$,$",
    );
    let (out, warnings) = down(&model("IFC4", &bare)).unwrap();
    assert_eq!(records(&out, "IFCPROPERTYSET").len(), 1);
    assert!(property(&out, "Description").is_none() && property(&out, "MapUnit").is_none());
    let joined = warnings.join("\n");
    assert!(joined.contains("ePSet_ProjectedCRS"));
    assert!(!joined.contains("not returned on readback"));
    let georef = read(&out).unwrap();
    assert_eq!(georef.crs_name.as_deref(), Some("EPSG:2056"));
    assert_eq!(georef.source, None);
}

#[test]
fn unknown_si_prefix_on_map_unit_is_refused_while_known_prefixes_are_carried_12564() {
    let unknown = ifc4().replace(
        "#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCSIUNIT(*,.LENGTHUNIT.,.FOO.,.METRE.);",
    );
    let error = down(&model("IFC4", &unknown)).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");

    let kilo = ifc4().replace(
        "#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
        "#7=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);",
    );
    let (out, _) = down(&model("IFC4", &kilo)).unwrap();
    assert!(property(&out, "MapUnit").is_some_and(|l| l.contains("IFCLABEL('KILOMETRE')")));
}

#[test]
fn missing_or_unreadable_project_length_unit_refuses_admission_12564() {
    let no_units = ifc4()
        .replace("'Zone 1',#7)", "'Zone 1',$)")
        .replace("(#11),#8);", "(#11),$);");
    let error = down(&model("IFC4X3", &no_units)).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");

    for bad in [
        ifc4().replace("#8=IFCUNITASSIGNMENT((#14));", "#8=IFCUNITASSIGNMENT(());"),
        ifc4().replace(
            "#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
            "#14=IFCSIUNIT(*,.LENGTHUNIT.,.FOO.,.METRE.);",
        ),
    ] {
        let error = down(&model("IFC4", &bad)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
}

#[test]
fn named_imperial_project_units_and_positive_length_measure_factors_are_admitted_12564() {
    let with_project_unit = |units: &str| {
        format!(
            "{}\n{units}",
            ifc4().replace("#8=IFCUNITASSIGNMENT((#14));", "#8=IFCUNITASSIGNMENT((#15));")
        )
    };
    let foot_chain = "#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#19=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(25.4),#14);
#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'INCH',#19);
#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(12.),#18);
#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'FOOT',#17);";
    let (out, _) = down(&model("IFC4", &with_project_unit(foot_chain))).unwrap();
    assert_eq!(records(&out, "IFCPROPERTYSET").len(), 2);

    // Arbitrary unnamed chain (VENDOR_UNIT -> 12 INCH) still refuses.
    let vendor_chain = foot_chain.replace("'FOOT'", "'VENDOR_UNIT'");
    let error = down(&model("IFC4", &with_project_unit(&vendor_chain))).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");

    // IFCPOSITIVELENGTHMEASURE conversion factor against SI metre is admitted.
    let positive_factor = "#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#17=IFCMEASUREWITHUNIT(IFCPOSITIVELENGTHMEASURE(0.5),#7);
#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'CUSTOM_UNIT',#17);";
    let (out, _) = down(&model("IFC4", &with_project_unit(positive_factor))).unwrap();
    assert_eq!(records(&out, "IFCPROPERTYSET").len(), 2);

    // #14314: the two component slots alone do not establish the record type.
    let wrong_type = positive_factor.replace("IFCMEASUREWITHUNIT", "IFCVECTOR");
    let error = down(&model("IFC4", &with_project_unit(&wrong_type))).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");

    // Non-positive factor still refuses.
    let zero_factor = positive_factor.replace("0.5", "0.");
    let error = down(&model("IFC4", &with_project_unit(&zero_factor))).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
}

#[test]
fn all_unset_crs_or_conversion_refuses_instead_of_silently_dropping_12564() {
    let empty_crs_body = ifc4().replace(
        "'EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7",
        "$,$,$,$,$,$,$",
    );
    let empty_crs_alone = empty_crs_body.replace(MAP, "");
    let empty_conversion = ifc4().replace(MAP, "#13=IFCMAPCONVERSION(#11,#12,$,$,$,$,$,$);");
    for source in [empty_crs_alone, empty_crs_body, empty_conversion] {
        let error = down(&model("IFC4", &source)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
}

#[test]
fn what_it_cannot_carry_whole_still_refuses_12564() {
    for source in [
        format!("{}\n#20=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,$);", ifc4()),
        format!("{}\n#20=IFCMAPCONVERSION(#11,#12,1.,2.,3.,$,$,$);", ifc4()),
        ifc4().replace("'Zone 1',#7)", "'Zone 1',#8)"),
        ifc4().replace("'Zone 1',#7)", "'Zone 1',#99)"),
    ] {
        let error = down(&model("IFC4", &source)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
}

fn global_ids(out: &str, kind: &str) -> Vec<String> {
    records(out, kind)
        .iter()
        .filter_map(|l| l.split('\'').nth(1).map(str::to_string))
        .collect()
}

#[test]
fn the_global_ids_derive_from_the_ifc_project_not_an_express_id_12564() {
    let first = down(&model("IFC4", &ifc4())).unwrap().0;
    let other = down(&model(
        "IFC4",
        &ifc4().replace("0YvctVUKr0kugbFTf53O9L", "1ZwdtWVLs1lvhcGUg64P0M"),
    ))
    .unwrap()
    .0;
    for kind in ["IFCPROPERTYSET", "IFCRELDEFINESBYPROPERTIES"] {
        let (a, b) = (global_ids(&first, kind), global_ids(&other, kind));
        assert_eq!(a.len(), 2);
        assert!(a.iter().all(|g| !b.contains(g)), "{kind}: {a:?} {b:?}");
    }
    assert_eq!(
        global_ids(&down(&model("IFC4", &ifc4())).unwrap().0, "IFCPROPERTYSET"),
        global_ids(&first, "IFCPROPERTYSET")
    );
}

fn with_unit(name: &str, factor: &str) -> String {
    format!("{}\n#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'{name}',#17);\n#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({factor}),#7);", ifc4().replace("'Zone 1',#7)", "'Zone 1',#15)"))
}

#[test]
fn a_conversion_based_map_unit_is_carried_when_the_readers_scale_matches_its_factor_12564() {
    let (out, _) = down(&model("IFC4", &with_unit("FOOT", "0.3048"))).unwrap();
    assert!(property(&out, "MapUnit").is_some_and(|l| l.contains("IFCLABEL('FOOT')")));
    assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.3048));
}

#[test]
fn clarkes_link_survives_ifc2x3_export_only_with_its_own_factor_14603() {
    let source = |factor: &str| {
        model(
            "IFC4",
            &format!(
                "{BASE}
#12=IFCPROJECTEDCRS('EPSG:2066',$,$,$,$,$,#15);
{MAP}
#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'Clarke''s link',#17);
#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({factor}),#7);"
            ),
        )
    };
    let (out, _) = down(&source("0.201166195164")).unwrap();
    assert!(property(&out, "MapUnit").is_some_and(|line| line.contains("IFCLABEL('Clarke''s link')")));
    assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.201166195164));

    let error = down(&source("0.201168")).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
}

#[test]
fn a_map_unit_needs_an_actual_measure_with_unit_14314() {
    // #14 is the project's millimetre. 304.8 mm is exactly one FOOT.
    let source = with_unit("FOOT", "304.8").replace("IFCLENGTHMEASURE(304.8),#7", "IFCLENGTHMEASURE(304.8),#14");
    let (out, _) = down(&model("IFC4", &source)).unwrap();
    assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.3048));

    let wrong_type = source.replace("IFCMEASUREWITHUNIT", "IFCVECTOR");
    let error = down(&model("IFC4", &wrong_type)).unwrap_err();
    assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
}

#[test]
fn a_conversion_based_map_unit_with_an_escaped_name_is_read_back_at_its_scale_12564() {
    for name in [r"\X\46OOT", r"\X2\0046\X0\OOT"] {
        let (out, _) = down(&model("IFC4", &with_unit(name, "0.3048"))).unwrap();
        let label = format!("IFCLABEL('{name}')");
        assert!(property(&out, "MapUnit").is_some_and(|line| line.contains(&label)));
        assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.3048));
    }
}

/// #14048: a comment in the ConversionFactor's value is trivia, as the readers take it.
#[test]
fn a_commented_conversion_factor_is_read_as_the_readers_read_it_14048() {
    // On one line, and across LF and CRLF, as the TypeScript twin reads it.
    for eol in ["", "\n", "\r\n"] {
        let source = with_unit("FOOT", "0.3048").replace("IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048)", &format!("IFCMEASUREWITHUNIT(/* ft */IFCLENGTHMEASURE(/* m */{eol}0.3048)"));
        let (out, _) = down(&model("IFC4", &source)).unwrap();
        assert!(property(&out, "MapUnit").is_some_and(|l| l.contains("IFCLABEL('FOOT')")), "{eol:?}: {out}");
        assert_eq!(read(&out).unwrap().map_unit_scale, Some(0.3048), "{eol:?}");
    }
}

#[test]
fn a_conversion_based_map_unit_the_readers_would_scale_differently_is_refused_12564() {
    for source in [with_unit("SITE_FOOT", "0.3048"), with_unit("FOOT", "1.0")] {
        let error = down(&model("IFC4", &source)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
}

#[test]
fn a_source_that_already_has_a_set_it_would_write_refuses_on_any_object_or_none_12564() {
    let set = |name: &str| {
        format!("{}\n#20=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',#2,'{name}',$,(#21));\n#21=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),$);", ifc4())
    };
    let existing = |name: &str| {
        format!(
            "{}\n#22=IFCRELDEFINESBYPROPERTIES('0bbbbbbbbbbbbbbbbbbbbb',#2,$,$,(#1),#20);",
            set(name)
        )
    };
    // The readers keep the first set of each georeferencing name anywhere, by its decoded name, and pair them:
    // an escaped spelling, an unattached set, or a rigid operation or geographic CRS set would change what they read.
    for data in [
        existing("ePSet_MapConversion"),
        existing("EPSET_PROJECTEDCRS"),
        existing("\\X2\\0065\\X0\\PSet_MapConversion"),
        set("ePSet_MapConversion"),
        set("ePSet_RigidOperation"),
        set("ePset_GeographicCRS"),
    ] {
        let error = down(&model("IFC4", &data)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
    let (out, _) = down(&model("IFC4", &existing("Pset_Other"))).unwrap();
    assert!(set_names(&out).contains(&"ePSet_ProjectedCRS".to_string()));
}

#[test]
fn a_set_it_would_write_inside_a_list_a_relationship_defines_refuses_12564() {
    // A bare list, or the IFC4 IfcPropertySetDefinitionSet written with its type.
    for sets in ["(#23,#20)", "IFCPROPERTYSETDEFINITIONSET((#23,#20))"] {
        let listed = format!("{}\n#20=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',#2,'ePSet_ProjectedCRS',$,(#21));\n#21=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),$);\n#23=IFCPROPERTYSET('0cccccccccccccccccccc0',#2,'Pset_Other',$,(#21));\n#22=IFCRELDEFINESBYPROPERTIES('0bbbbbbbbbbbbbbbbbbbbb',#2,$,$,(#1),{sets});", ifc4());
        let error = down(&model("IFC4", &listed)).unwrap_err();
        assert!(error.contains("IFCPROJECTEDCRS"), "{error}");
    }
}

#[test]
fn a_property_mutation_leaves_no_dangling_reference_to_an_omitted_record_12564() {
    let options = StepOptions {
        schema: Some("IFC2X3".into()),
        property_mutations: vec![crate::PropMutation {
            express_id: 12,
            pset_name: "Pset_X".into(),
            prop_name: "P".into(),
            value: "IFCLABEL('v')".into(),
        }],
        ..StepOptions::default()
    };
    // An edited export does not arm the prepass, so it still refuses rather than leave a relationship naming #12.
    let Err(error) = export_step_with_diagnostics(model("IFC4", &ifc4()).as_bytes(), &options)
    else {
        panic!("an edited export with an IfcProjectedCRS must refuse");
    };
    assert!(error.to_string().contains("IFCPROJECTEDCRS"), "{error}");
    // Unedited, the same source converts.
    assert!(down(&model("IFC4", &ifc4())).is_ok());
}

/// An attribute edit with no property edit is an edit too, on the IfcProject (its GlobalId is the
/// seed of the written GlobalIds) or on any other record: the prepass is not armed, so the export
/// refuses as it did before the conversion existed.
#[test]
fn an_attribute_edit_without_a_property_edit_does_not_arm_the_prepass_12564() {
    for (express_id, index, value) in [(1, 0, "'2aaaaaaaaaaaaaaaaaaaaa'"), (11, 1, "'Plan'")] {
        let options = StepOptions {
            schema: Some("IFC2X3".into()),
            attribute_mutations: vec![crate::AttrMutation {
                express_id,
                index,
                value: value.into(),
            }],
            ..StepOptions::default()
        };
        let Err(error) = export_step_with_diagnostics(model("IFC4", &ifc4()).as_bytes(), &options)
        else {
            panic!("an export with an edited #{express_id} must refuse");
        };
        assert!(error.to_string().contains("IFCPROJECTEDCRS"), "{error}");
    }
}

/// The IFC2X3 property set georeferences the whole project, so the conversion's SourceCRS must be
/// the project's one 3D context: a conversion on another context would move the model context too.
#[test]
fn a_conversion_on_a_context_other_than_the_sole_model_context_refuses_12564() {
    let plan = "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#10,$);";
    let model3d = "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model2',3,1.E-5,#10,$);";
    // A 2D Plan context beside the model context, the conversion on the model: carried.
    let beside = format!("{}\n{plan}", ifc4().replace("(#11),#8)", "(#11,#20),#8)"));
    let (out, _) = down(&model("IFC4", &beside)).unwrap();
    assert!(set_names(&out).contains(&"ePSet_MapConversion".to_string()));
    // The model context listed twice, its dimension behind a comment: still the one 3D context.
    let twice = ifc4()
        .replace("(#11),#8)", "(#11,#11),#8)")
        .replace("'Model',3,", "'Model',3/*dim*/,");
    let (out, _) = down(&model("IFC4", &twice)).unwrap();
    assert!(set_names(&out).contains(&"ePSet_MapConversion".to_string()));
    // The model context's own dimension spelled +3: still 3D, still carried.
    let signed = ifc4().replace("'Model',3,", "'Model',+3,");
    let (out, _) = down(&model("IFC4", &signed)).unwrap();
    assert!(set_names(&out).contains(&"ePSet_MapConversion".to_string()));
    for source in [
        // The conversion on the Plan context.
        format!(
            "{}\n{plan}",
            ifc4()
                .replace("(#11),#8)", "(#11,#20),#8)")
                .replace("IFCMAPCONVERSION(#11,", "IFCMAPCONVERSION(#20,")
        ),
        // A second 3D context beside the one the conversion names.
        format!(
            "{}\n{model3d}",
            ifc4().replace("(#11),#8)", "(#11,#20),#8)")
        ),
        // A context the project does not list.
        format!(
            "{}\n{model3d}",
            ifc4().replace("IFCMAPCONVERSION(#11,", "IFCMAPCONVERSION(#20,")
        ),
    ]
    .into_iter()
    // A second 3D context whose dimension is spelled +3 or 03 is still 3D.
    .chain(["+3", "03"].map(|three| {
        format!(
            "{}\n{}",
            ifc4().replace("(#11),#8)", "(#11,#20),#8)"),
            model3d.replace("'Model2',3,", &format!("'Model2',{three},"))
        )
    })) {
        let error = down(&model("IFC4", &source)).unwrap_err();
        assert!(
            error.contains("IFCPROJECTEDCRS") || error.contains("IFCMAPCONVERSION"),
            "{error}"
        );
    }
}

/// The GlobalIds the TypeScript twin mints for the same file (the same literals are pinned in
/// `schema-converter-georef-psets.test.ts`): both seed from the IfcProject GlobalId without its quotes.
#[test]
fn written_global_ids_match_the_typescript_twin_12564() {
    let (out, _) = down(&model("IFC4", &ifc4())).unwrap();
    let guids = |kind: &str| -> Vec<String> {
        records(&out, kind)
            .iter()
            .filter_map(|l| l.split('\'').nth(1).map(str::to_string))
            .collect()
    };
    assert_eq!(
        guids("IFCPROPERTYSET"),
        ["1QwQGaqcYR_mI_EqiUOENM", "21UzSbR2Tu4D_zdr4Ayo_h"]
    );
    assert_eq!(
        guids("IFCRELDEFINESBYPROPERTIES"),
        ["17fTJFWPY4nOW8kYUA23mn", "3UYtLgfGbK5qU4RCrDIq2Z"]
    );
}

/// A comment holding `(` and the CRS id before a record's arguments names nothing: the scan for
/// what names the CRS skips it whole, so the conversion is still carried.
#[test]
fn a_comment_before_the_arguments_names_nothing_12564() {
    let commented = ifc4().replace(
        "#9=IFCCARTESIANPOINT((0.,0.,0.));",
        "#9=IFCCARTESIANPOINT/* (#12 */((0.,0.,0.));",
    );
    let (out, _) = down(&model("IFC4", &commented)).unwrap();
    assert_eq!(
        set_names(&out),
        ["ePSet_ProjectedCRS", "ePSet_MapConversion"]
    );
}
