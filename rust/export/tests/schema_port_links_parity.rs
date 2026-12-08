// SPDX-License-Identifier: MPL-2.0
//! #12559: IFC4 -> IFC2X3 port-link downgrade removes converted ports from `IfcRelNests`
//! (respecting IFC2X3 `IfcRelNests.WR1`), preserves valid siblings and STEP trivia,
//! omits emptied nestings, leaves non-element (type/proxy) nestings explicit, and refuses
//! `property_mutations` targeting omitted nestings.
use ifc_lite_export::{
    export_step_with_diagnostics, export_step_with_log, PropMutation, StepOptions,
};

const IFC4: &str = include_str!("fixtures/schema_port_links.ifcdata");

fn source(data: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\n\
         ENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn records<'a>(out: &'a str, ty: &str) -> Vec<&'a str> {
    out.lines()
        .filter(|l| l.contains(&format!("={ty}(")))
        .collect()
}

#[test]
fn omits_emptied_port_nesting_and_leaves_type_nesting_unchanged_in_both_writers_12559() {
    let src = source(IFC4);
    let opts = StepOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let direct = export_step_with_diagnostics(src.as_bytes(), &opts)
        .unwrap()
        .0;
    let logged = export_step_with_log(src.as_bytes(), &opts, &Default::default())
        .unwrap()
        .0;
    for out in [&direct, &logged] {
        let rels = records(out, "IFCRELCONNECTSPORTTOELEMENT");
        assert_eq!(rels.len(), 2, "{out}");
        assert!(rels[0].ends_with(",'NestedPorts','Supply and return',#3,#2);"), "{}", rels[0]);
        assert!(rels[1].ends_with(",'NestedPorts','Supply and return',#4,#2);"), "{}", rels[1]);
        assert!(!rels.iter().any(|l| l.contains("#6,")), "{out}");
        assert_eq!(
            records(out, "IFCRELNESTS"),
            vec!["#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));"],
            "{out}"
        );
    }
}

#[test]
fn reports_metadata_when_an_emptied_nesting_has_no_replacement_12587() {
    let preconnected = format!("{IFC4}\n\
        #9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n\
        #10=IFCRELCONNECTSPORTTOELEMENT('7ZvctVUKr0kugbFTf53O9L',$,$,$,#4,#2);");
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (out, _, warnings) = export_step_with_diagnostics(source(&preconnected).as_bytes(), &opts).unwrap();
    assert_eq!(records(&out, "IFCRELCONNECTSPORTTOELEMENT").len(), 2);
    assert!(!out.lines().any(|line| line.starts_with("#5=")));
    assert!(warnings.iter().any(|warning| warning == "1 structural conversion record(s): IfcRelNests OwnerHistory, Name or Description is omitted because no replacement IfcRelConnectsPortToElement is written (#9668)."), "{warnings:?}");
}

#[test]
fn prunes_converted_ports_from_mixed_nesting_preserving_valid_siblings_and_trivia_12559() {
    let mixed = "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);\n\
        #2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'FittingA',$,$,$,$,$,.JUNCTION.);\n\
        #3=IFCDISTRIBUTIONPORT('2YvctVUKr0kugbFTf53O9L',$,'In',$,$,$,.SINK.,$,$);\n\
        #4=IFCDISTRIBUTIONPORT('3YvctVUKr0kugbFTf53O9L',$,'Out',$,$,$,.SOURCE.,$,$);\n\
        #10=IFCDUCTFITTING('8YvctVUKr0kugbFTf53O9L',$,'FittingB',$,$,$,$,$,.JUNCTION.);\n\
        #5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L'/*g*/,$,'Mixed',$,/*host*/#2,/*pre*/(/*p1*/#3,/*keep*/#10,/*p2*/#4)/*post*/);";
    let opts = StepOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let out = export_step_with_diagnostics(source(mixed).as_bytes(), &opts)
        .unwrap()
        .0;
    let plain = export_step_with_diagnostics(source(IFC4).as_bytes(), &opts)
        .unwrap()
        .0;
    let global_ids = |s: &str| -> Vec<String> {
        records(s, "IFCRELCONNECTSPORTTOELEMENT")
            .into_iter()
            .map(|l| l.split('\'').nth(1).unwrap().to_string())
            .collect()
    };
    assert_eq!(global_ids(&out), global_ids(&plain), "{out}");
    let rels = records(&out, "IFCRELCONNECTSPORTTOELEMENT");
    assert!(rels[0].ends_with(",'Mixed',$,#3,#2);"), "{}", rels[0]);
    assert!(rels[1].ends_with(",'Mixed',$,#4,#2);"), "{}", rels[1]);
    assert_eq!(
        records(&out, "IFCRELNESTS"),
        vec!["#5=IFCRELNESTS('0ZvctVUKr0kugbFTf53O9L'/*g*/,$,'Mixed',$,/*host*/#2,/*pre*/(/*keep*/#10)/*post*/);"],
        "{out}"
    );
}

#[test]
fn prunes_already_connected_port_from_element_nesting_12559() {
    let connected = IFC4.replace(
        "#8=",
        "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=",
    );
    let opts = StepOptions {
        schema: Some("IFC2X3".into()),
        ..Default::default()
    };
    let out = export_step_with_diagnostics(source(&connected).as_bytes(), &opts)
        .unwrap()
        .0;
    let rels = records(&out, "IFCRELCONNECTSPORTTOELEMENT");
    assert_eq!(rels.len(), 2, "{out}");
    assert!(rels.contains(&"#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);"));
    assert_eq!(
        records(&out, "IFCRELNESTS"),
        vec!["#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));"],
        "{out}"
    );
}

#[test]
fn refuses_property_mutations_targeting_omitted_port_nesting_12559() {
    let prop = |express_id: u32, name: &str| PropMutation {
        express_id,
        pset_name: format!("Pset_{express_id}"),
        prop_name: name.into(),
        value: "IFCLABEL('v')".into(),
    };
    let opts = StepOptions {
        schema: Some("IFC2X3".into()),
        property_mutations: vec![prop(2, "KeptHost"), prop(5, "OmittedNest")],
        ..Default::default()
    };
    let (out, stats, _) =
        export_step_with_diagnostics(source(IFC4).as_bytes(), &opts).unwrap();
    assert_eq!(stats.property_mutations_refused, 1, "{out}");
    assert!(!out.lines().any(|l| l.starts_with("#5=")), "{out}");
    let defs = records(&out, "IFCRELDEFINESBYPROPERTIES");
    assert_eq!(defs.len(), 1, "{out}");
    assert!(defs[0].contains("(#2),"), "{}", defs[0]);
    assert!(!defs[0].contains("(#5),"), "{}", defs[0]);
}

#[test]
fn a_proxied_connection_does_not_reserve_its_port_12587() {
    let data = format!("{IFC4}\n\
        #9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',#20,$,$,#3,#2);\n\
        #20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);");
    let src = source(&data);
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let direct = export_step_with_diagnostics(src.as_bytes(), &opts).unwrap().0;
    let logged = export_step_with_log(src.as_bytes(), &opts, &Default::default()).unwrap().0;
    for out in [&direct, &logged] {
        assert!(out.lines().any(|line| line.starts_with("#9=IFCPROXY(")), "{out}");
        assert!(!out.lines().any(|line| line.starts_with("#20=")), "{out}");
        let links = records(out, "IFCRELCONNECTSPORTTOELEMENT");
        assert_eq!(links.len(), 2, "{out}");
        assert_eq!(links.iter().filter(|line| line.ends_with(",#3,#2);")).count(), 1, "{out}");
        assert_eq!(links.iter().filter(|line| line.ends_with(",#4,#2);")).count(), 1, "{out}");
    }
}

#[test]
fn a_proxied_nesting_leaves_its_port_for_a_later_nesting_12587() {
    let malformed = IFC4.replace("(#3,#4));", "(#3,#4,#20));");
    let data = format!("{malformed}\n\
        #9=IFCRELNESTS('7ZvctVUKr0kugbFTf53O9L',$,'Eligible',$,#2,(#3));\n\
        #20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);");
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let out = export_step_with_diagnostics(source(&data).as_bytes(), &opts).unwrap().0;
    assert!(out.lines().any(|line| line.starts_with("#5=IFCPROXY(")), "{out}");
    assert!(!out.lines().any(|line| line.starts_with("#20=")), "{out}");
    let links = records(&out, "IFCRELCONNECTSPORTTOELEMENT");
    assert_eq!(links.len(), 1, "{out}");
    assert!(links[0].ends_with(",'Eligible',$,#3,#2);"), "{out}");
}

#[test]
fn a_non_port_referrer_prevents_omitting_a_configuration_12587() {
    let data = format!("{IFC4}\n\
        #9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',#20,$,$,#3,#2);\n\
        #10=IFCBUILDINGELEMENTPROXY('8ZvctVUKr0kugbFTf53O9L',$,$,$,$,#20,$,$,$);\n\
        #20=IFCSTRUCTURALLOADCONFIGURATION($,(),$);");
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let Err(err) = export_step_with_diagnostics(source(&data).as_bytes(), &opts) else {
        panic!("the configuration still has a non-port referrer");
    };
    assert!(err.to_string().contains("IFCSTRUCTURALLOADCONFIGURATION"), "{err}");
}
