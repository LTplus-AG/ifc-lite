# Adds throwaway tests that print what the code does; never committed.
def add(path, text):
    source = open(path).read()
    open(path, 'w').write(source + text)
add('rust/export/src/cityjson_tests.rs', '''
#[test]
fn zz_finding_city() {
    for pad in [0, 260] {
        let pad = ",$".repeat(pad);
        let file = format!("ISO-10303-21;\\nHEADER;\\nFILE_SCHEMA(('IFC4'));\\nENDSEC;\\nDATA;\\n\\
            #1=IFCPROJECT('p',$,'P',$,$,$,$,$,$);\\n#2=IFCBUILDING('b',$,'B',$,$,$,$,$,$,$,$,${pad});\\n\\
            #4=IFCBUILDING('c',$,'Other',$,$,$,$,$,$,$,$,$);\\n#3=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,$,$);\\n\\
            #10=IFCWALL('w',$,'W',$,$,$,$,$,$);\\n#20=IFCRELAGGREGATES('x',$,$,$,#1,(#2,#4));\\n\\
            #21=IFCRELAGGREGATES('y',$,$,$,#2,(#3));\\n#22=IFCRELCONTAINEDINSPATIALSTRUCTURE('z',$,$,$,(#10),#3);\\nENDSEC;\\nEND-ISO-10303-21;\\n");
        match crate::cityjson::try_export_cityjson(file.as_bytes(), &Default::default()) {
            Ok(out) => println!("RC CITY pad={} buildings={} objects={} warnings={:?}", pad.len() / 2, out.buildings, out.city_objects, out.warnings),
            Err(error) => println!("RC CITY pad={} refused: {error}", pad.len() / 2),
        }
    }
}
''')
add('rust/processing/src/data_model/refused_container_tests.rs', '''
#[test]
fn zz_finding_unit() {
    for pad in [0, 260] {
        let pad = ",$".repeat(pad);
        let file = format!("ISO-10303-21;\\nHEADER;\\nFILE_SCHEMA(('IFC4'));\\nENDSEC;\\nDATA;\\n\\
            #1=IFCPROJECT('p',$,'P',$,$,$,$,$,#5{pad});\\n#5=IFCUNITASSIGNMENT((#6));\\n#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\\n\\
            #2=IFCBUILDINGSTOREY('s',$,'S',$,$,$,$,$,.ELEMENT.,3000.);\\n#20=IFCRELAGGREGATES('x',$,$,$,#1,(#2));\\nENDSEC;\\nEND-ISO-10303-21;\\n");
        let model = extract_data_model(&file);
        let storey = model.spatial_hierarchy.nodes.iter().find(|n| n.entity_id == 2).unwrap();
        println!("RC UNIT pad={} elevation={:?}", pad.len() / 2, storey.elevation);
    }
}
''')
