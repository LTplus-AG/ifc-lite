// SPDX-License-Identifier: MPL-2.0
use crate::step::{export_step_with_diagnostics, StepOptions};
use std::collections::HashSet;

const IFC4: &str = include_str!("../tests/fixtures/schema_port_links.ifcdata");

fn convert(data: &str, schema: &str) -> String {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    export_step_with_diagnostics(
        source.as_bytes(),
        &StepOptions {
            schema: Some(schema.into()),
            ..StepOptions::default()
        },
    )
    .unwrap()
    .0
}

fn connections(out: &str) -> Vec<&str> {
    out.lines()
        .filter(|l| l.contains("=IFCRELCONNECTSPORTTOELEMENT("))
        .collect()
}

fn nestings(out: &str) -> Vec<&str> {
    out.lines()
        .filter(|l| l.contains("=IFCRELNESTS("))
        .collect()
}

#[test]
fn connects_each_port_nested_under_an_element_on_a_downgrade() {
    let out = convert(IFC4, "IFC2X3");
    let rels = connections(&out);
    assert_eq!(rels.len(), 2, "{out}");
    assert!(rels[0].ends_with(",'NestedPorts','Supply and return',#3,#2);"), "{}", rels[0]);
    assert!(rels[1].ends_with(",'NestedPorts','Supply and return',#4,#2);"), "{}", rels[1]);
    assert_eq!(
        nestings(&out),
        vec!["#8=IFCRELNESTS('1ZvctVUKr0kugbFTf53O9L',$,'TypePorts',$,#7,(#6));"],
        "{out}"
    );
}

#[test]
fn skips_a_connected_port_and_other_target_schemas() {
    let connected = IFC4.replace(
        "#8=",
        "#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',$,$,$,#3,#2);\n#8=",
    );
    assert_eq!(connections(&convert(&connected, "IFC2X3")).len(), 2);
    assert_eq!(connections(&convert(&connected, "IFC4X3")).len(), 1);
}

#[test]
fn connects_only_port_in_the_filtered_nesting_12587() {
    let source = format!("DATA;\n{IFC4}\nENDSEC;");
    let mut ids = 100..;
    let ports = super::PortLinks::scan(source.as_bytes(), &|_, _| true, HashSet::new(), &mut || ids.next());
    // Native export scans bytes directly. Exercise the rewrite boundary with the equivalent narrowed record.
    let mut diagnostics = crate::schema_structural_diagnostics::StructuralDiagnostics::default();
    diagnostics.ports = ports;
    let args = crate::step_slot::split_top_level_args("'0ZvctVUKr0kugbFTf53O9L',$,'NestedPorts','Supply and return',#2,(#4)").unwrap();
    let (body, dropped) = diagnostics.rewrite(5, "IFCRELNESTS", &args).unwrap();
    assert!(body.is_empty());
    assert_eq!(dropped, 0);
    let connections = diagnostics.added();
    assert_eq!(connections.len(), 1);
    assert!(connections[0].ends_with(",'NestedPorts','Supply and return',#4,#2);"));
    assert!(diagnostics.warnings().is_empty());
}

fn rewrite_nestings(links: &mut super::PortLinks, source: &str) {
    let mut scanner = ifc_lite_core::EntityScanner::new(source.as_bytes());
    while let Some((id, ty, start, end)) = scanner.next_entity() {
        if ty == "IFCRELNESTS" {
            let args = crate::schema_structural_varying::record(source.as_bytes(), start, end).unwrap();
            links.rewrite(id, &args);
        }
    }
}

/// Plan connections with the omissions supplied by the writer.
fn planned_lines(data: &str, withheld: &HashSet<u32>) -> Vec<String> {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    let mut next = 100;
    let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, withheld.clone(), &mut || {
        next += 1;
        Some(next)
    });
    rewrite_nestings(&mut links, &source);
    links.added()
}

/// #12587: a nesting naming an omitted record cannot claim its ports.
#[test]
fn skips_a_nesting_that_names_a_withheld_id() {
    let source = format!(
        "#20=IFCWALL($,$,$,$,$,$,$,$,$);\n{}\n#9=IFCRELNESTS('7ZvctVUKr0kugbFTf53O9L',$,$,$,#2,(#3));",
        IFC4.replace("(#3,#4));", "(#3,#4,#20));")
    );
    let added = planned_lines(&source, &HashSet::from([20]));
    assert_eq!(added.len(), 1, "{added:?}");
    assert!(added[0].ends_with(",$,$,#3,#2);"), "{}", added[0]);
    assert_eq!(planned_lines(&source, &HashSet::new()).len(), 2);
}

/// #12587: an omitted reference prevents a source connection from reserving its port.
#[test]
fn skips_port_reservation_for_source_connection_naming_a_withheld_id() {
    let source = format!(
        "#20=IFCOWNERHISTORY($,$,$,$,$,$,$,0);\n{IFC4}\n#9=IFCRELCONNECTSPORTTOELEMENT('6ZvctVUKr0kugbFTf53O9L',#20,$,$,#3,#2);"
    );
    let added = planned_lines(&source, &HashSet::from([20]));
    assert_eq!(added.len(), 2, "{added:?}");
    assert!(added.iter().any(|l| l.ends_with(",#3,#2);")), "{added:?}");
    assert!(added.iter().any(|l| l.ends_with(",#4,#2);")), "{added:?}");
    let surviving = planned_lines(&source, &HashSet::new());
    assert_eq!(surviving.len(), 1, "{surviving:?}");
    assert!(surviving[0].ends_with(",#4,#2);"), "{surviving:?}");
}

/// #12559: a host the IFC2X3 output writes as an `IFCPROXY` is not an `IfcElement` there: no connection.
#[test]
fn skips_a_host_that_becomes_a_proxy() {
    let feature = IFC4.replace(
        "#2=IFCDUCTFITTING('1YvctVUKr0kugbFTf53O9L',$,'Fitting',$,$,$,$,$,.JUNCTION.);",
        "#2=IFCSURFACEFEATURE('1YvctVUKr0kugbFTf53O9L',$,'Feature',$,$,$,$,$,$);",
    );
    assert_eq!(planned_lines(&feature, &HashSet::new()).len(), 0);
    // Control: a renamed host that stays an element (IfcDuctFitting -> IfcFlowFitting) still links.
    assert_eq!(planned_lines(IFC4, &HashSet::new()).len(), 2);
}

/// An id space with room for one more id cannot link a nesting of two ports: it gets neither.
#[test]
fn an_exhausted_id_space_leaves_no_nesting_half_linked() {
    let source = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{IFC4}\nENDSEC;END-ISO-10303-21;");
    let mut spent = 0u32;
    let mut links = super::PortLinks::scan(source.as_bytes(), &|_, _| true, HashSet::new(), &mut || {
        spent += 1;
        (spent <= 1).then_some(100 + spent)
    });
    rewrite_nestings(&mut links, &source);
    assert!(links.added().is_empty());
}
