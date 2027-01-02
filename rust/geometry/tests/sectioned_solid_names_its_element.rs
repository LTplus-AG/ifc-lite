// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A sectioned solid drawn only up to the end of its line is reported under
//! the element that owns it, in the walk every load takes (#16102).

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{BudgetRefusal, GeometryRouter, Mesh};
use rustc_hash::FxHashMap;

/// A beam and a beam type, each with a solid from 0 to `to` on a line of `length`,
/// and an alignment to be loaded after them. All lengths in file units.
fn model(length: f64, to: f64, units: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
         #2=IFCCARTESIANPOINT(({length:?},0.,0.));\n\
         #3=IFCPOLYLINE((#1,#2));\n\
         #10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);\n\
         #11=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(0.),$,$,$,#3);\n\
         #12=IFCAXIS2PLACEMENTLINEAR(#11,$,$);\n\
         #13=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE({to:?}),$,$,$,#3);\n\
         #14=IFCAXIS2PLACEMENTLINEAR(#13,$,$);\n\
         #15=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#12,#14));\n\
         #16=IFCSECTIONEDSOLIDHORIZONTAL(#3,(#10,#10),(#12,#14));\n\
         #20=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
         #21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#20,$);\n\
         #22=IFCLOCALPLACEMENT($,#20);\n\
         #23=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#15));\n\
         #24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
         #25=IFCBEAM('beam-with-solid-------',$,'Beam',$,$,#22,#24,$,$);\n\
         #26=IFCSHAPEREPRESENTATION(#21,'Body','AdvancedSweptSolid',(#16));\n\
         #27=IFCREPRESENTATIONMAP(#20,#26);\n\
         #28=IFCBEAMTYPE('type-with-solid-------',$,'Type',$,$,$,(#27),$,$,.BEAM.);\n\
         #29=IFCALIGNMENT('alignment-after-------',$,'Line',$,$,#22,$,$);\n\
         {units}\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn owner(entry: &BudgetRefusal) -> (u32, Option<u32>, Option<&str>, Option<&str>) {
    (entry.source_id, entry.product_id, entry.product_type.as_deref(), entry.global_id.as_deref())
}

const BEAM: (u32, Option<u32>, Option<&str>, Option<&str>) =
    (15, Some(25), Some("IfcBeam"), Some("beam-with-solid-------"));

#[test]
fn every_walk_names_the_shortened_element_and_no_later_one() {
    let source = model(100.0, 110.0, "");
    type Walk = fn(&GeometryRouter, &mut EntityDecoder) -> bool;
    let walks: [(&str, Walk); 4] = [
        ("sub-meshes", |router, decoder| {
            let beam = decoder.decode_by_id(25).unwrap();
            router.process_element_with_submeshes(&beam, decoder).is_ok()
        }),
        ("parts", |router, decoder| {
            let beam = decoder.decode_by_id(25).unwrap();
            router.process_element_parts(&beam, decoder).is_ok()
        }),
        ("one mesh", |router, decoder| {
            let beam = decoder.decode_by_id(25).unwrap();
            router.process_element(&beam, decoder).is_ok()
        }),
        ("with openings", |router, decoder| {
            let beam = decoder.decode_by_id(25).unwrap();
            router.process_element_with_voids(&beam, decoder, &FxHashMap::default()).is_ok()
        }),
    ];
    for (name, walk) in walks {
        let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
        let router = GeometryRouter::new();
        assert!(walk(&router, &mut decoder), "{name}");
        // A browser batch goes on with the same router: an alignment takes the
        // step-by-step path, which must not put its own name on the beam's entry.
        let alignment = decoder.decode_by_id(29).unwrap();
        let _ = router.process_element_parts(&alignment, &mut decoder);
        let (total, entries) = router.take_budget_refusal_report();
        assert_eq!((total, entries.len()), (1, 1), "{name}: {entries:?}");
        assert_eq!(owner(&entries[0]), BEAM, "{name}");
        // The viewer, the CLI and the console lines look for exactly this name.
        assert_eq!(entries[0].budget, "length in mm of a sectioned solid on its line");
        assert_eq!((entries[0].limit, entries[0].reached), (100_000, 110_000), "{name}");
    }
}

/// Loads a wall with `opening` in every way, under a site at the origin and under
/// one 10 m away, where the cut has a frame and no mapped cache of its own. Returns
/// every case in which the report is not one entry for the opening.
fn not_named_after_the_opening(opening: u32, solid: u32, global_id: &str) -> Vec<String> {
    type Walk = fn(&GeometryRouter, &mut EntityDecoder, &FxHashMap<u32, Vec<u32>>) -> bool;
    let walks: [(&str, Walk); 3] = [
        ("one mesh", |router, decoder, openings| {
            let wall = decoder.decode_by_id(55).unwrap();
            router.process_element_with_voids(&wall, decoder, openings).is_ok()
        }),
        ("parts", |router, decoder, openings| {
            let wall = decoder.decode_by_id(55).unwrap();
            router.process_element_with_voids_parts(&wall, decoder, openings).is_ok()
        }),
        ("sub-meshes", |router, decoder, openings| {
            let wall = decoder.decode_by_id(55).unwrap();
            router.process_element_with_submeshes_and_voids(&wall, decoder, openings).is_ok()
        }),
    ];
    let openings = FxHashMap::from_iter([(55, vec![opening])]);
    let mut wrong = Vec::new();
    for site in [0.0, 10.0] {
        let source = model(100.0, 110.0, &format!("\
            #50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,300.,4.);\n\
            #51=IFCDIRECTION((0.,0.,1.));\n\
            #52=IFCEXTRUDEDAREASOLID(#50,#20,#51,3.);\n\
            #53=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#52));\n\
            #54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));\n\
            #55=IFCWALL('wall-around-opening---',$,'Wall',$,$,#66,#54,$,$);\n\
            #56=IFCOPENINGELEMENT('opening-with-solid----',$,'Opening',$,$,#66,#24,$,$);\n\
            #57=IFCMAPPEDITEM(#27,#58);\n\
            #58=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$);\n\
            #59=IFCSHAPEREPRESENTATION(#21,'Body','MappedRepresentation',(#57));\n\
            #60=IFCPRODUCTDEFINITIONSHAPE($,$,(#59));\n\
            #61=IFCOPENINGELEMENT('opening-with-mapping--',$,'Opening',$,$,#66,#60,$,$);\n\
            #62=IFCCARTESIANPOINT(({site:?},0.,0.));\n\
            #63=IFCAXIS2PLACEMENT3D(#62,$,$);\n\
            #64=IFCLOCALPLACEMENT($,#63);\n\
            #65=IFCSITE('site------------------',$,'Site',$,$,#64,$,$,.ELEMENT.,$,$,$,$,$);\n\
            #66=IFCLOCALPLACEMENT(#64,#20);"));
        for (name, walk) in walks {
            let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
            let router = GeometryRouter::new();
            assert!(walk(&router, &mut decoder, &openings), "site at {site}, {name}");
            let (total, entries) = router.take_budget_refusal_report();
            let got: Vec<_> = entries.iter().map(owner).collect();
            if total != 1 || got != [(solid, Some(opening), Some("IfcOpeningElement"), Some(global_id))] {
                wrong.push(format!("site at {site}, {name}: {total} {got:?}"));
            }
        }
    }
    wrong
}

/// The bounds and mesh probes of an opening run inside the host's walk. They
/// must not put the wall's name on the opening's solid.
#[test]
fn a_shortened_solid_in_an_opening_names_the_opening_only() {
    assert_eq!(not_named_after_the_opening(56, 15, "opening-with-solid----"), Vec::<String>::new());
}

#[test]
fn a_shortened_mapped_solid_in_an_opening_names_the_opening_only() {
    assert_eq!(not_named_after_the_opening(61, 16, "opening-with-mapping--"), Vec::<String>::new());
}

#[test]
fn a_type_without_occurrences_is_named_too() {
    let source = model(100.0, 110.0, "");
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let router = GeometryRouter::new();
    let (map, beam_type) = (decoder.decode_by_id(27).unwrap(), decoder.decode_by_id(28).unwrap());
    router.process_representation_map_for_product(&map, &beam_type, &mut decoder, &FxHashMap::default()).unwrap();
    let beam = decoder.decode_by_id(25).unwrap();
    router.process_element_parts(&beam, &mut decoder).unwrap();
    let (total, entries) = router.take_budget_refusal_report();
    assert_eq!(total, 2, "{entries:?}");
    assert_eq!(owner(&entries[0]), (16, Some(28), Some("IfcBeamType"), Some("type-with-solid-------")));
    assert_eq!(owner(&entries[1]), BEAM);
}

#[test]
fn lengths_are_millimetres_in_every_unit_and_equal_ones_are_not_reported() {
    let foot = "#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
        #41=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
        #42=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#41);\n\
        #43=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',#42);\n\
        #44=IFCUNITASSIGNMENT((#43));\n\
        #45=IFCPROJECT('project---------------',$,'P',$,$,$,$,(#21),#44);";
    let milli = "#43=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
        #44=IFCUNITASSIGNMENT((#43));\n\
        #45=IFCPROJECT('project---------------',$,'P',$,$,$,$,(#21),#44);";
    let metre = milli.replace(".MILLI.", "$");
    for (units, length, to, want) in [
        (metre.as_str(), 100.0, 110.0, Some((100_000, 110_000))),
        (milli, 8_000.0, 10_000.0, Some((8_000, 10_000))),
        (foot, 10.0, 20.0, Some((3_048, 6_096))),
        // Six decimals written, one step past the end: nothing visible is missing.
        (metre.as_str(), 12.345_678, 12.345_679, None),
    ] {
        let source = model(length, to, units);
        let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
        let router = GeometryRouter::with_units(&source, &mut decoder);
        let beam = decoder.decode_by_id(25).unwrap();
        let parts = router.process_element_parts(&beam, &mut decoder).unwrap();
        assert!(parts.iter().any(|mesh| !mesh.positions.is_empty()), "{length}: drawn");
        let (_, entries) = router.take_budget_refusal_report();
        assert_eq!(entries.first().map(|e| (e.limit, e.reached)), want, "{length} to {to}");
    }
}

/// The batch planner has no list to name the solid in, so it must not shorten one.
#[test]
fn a_construction_batch_keeps_refusing() {
    let source = model(100.0, 110.0, "");
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let router = GeometryRouter::new();
    let batch = router.plan_construction_items(&mut decoder, &[15], 1).unwrap();
    let why = format!("{:?}", batch.nodes()[0].requirement());
    assert!(why.contains("past the end of its line"), "{why}");
    assert_eq!(router.take_budget_refusal_report().0, 0);
}

fn volume(mesh: &Mesh) -> f64 {
    let at = |i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(mesh.positions[i as usize * 3 + k])) };
    let origin = at(mesh.indices[0]);
    mesh.indices.chunks_exact(3).map(|t| {
        let [a, b, c] = [at(t[0]), at(t[1]), at(t[2])].map(|p| -> [f64; 3] { std::array::from_fn(|k| p[k] - origin[k]) });
        (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
    }).sum()
}

/// Beam #169518 of Viadotto: 2.5 x 2.0 m, upright sections, horizontal length
/// sqrt(0.064050^2 + 0.500481^2) m. Calculated from the file, not from the mesh.
#[test]
fn a_shortened_beam_is_closed_and_has_the_volume_of_its_line() {
    let source = ifc_lite_testkit::fixture_text_or_skip!("buildingsmart/Viadotto_Acerno.ifc");
    let mut decoder = EntityDecoder::with_index(&source, build_entity_index(&source));
    let solid = decoder.decode_by_id(169_529).unwrap();
    let mesh = GeometryRouter::new().process_representation_item(&solid, &mut decoder).unwrap();
    let got = volume(&mesh);
    assert!((got - 2.5228).abs() < 1e-4, "{got} m3");
    let corner = |i: u32| -> [u32; 3] { std::array::from_fn(|k| mesh.positions[i as usize * 3 + k].to_bits()) };
    let mut edges: FxHashMap<([u32; 3], [u32; 3]), i32> = FxHashMap::default();
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [corner(t[0]), corner(t[1]), corner(t[2])];
        // The file's outline ends on its first point again. That side has no width, so its triangles have no area.
        if a == b || b == c || c == a {
            continue;
        }
        for edge in [(a, b), (b, c), (c, a)] {
            *edges.entry(edge).or_default() += 1;
        }
    }
    assert_eq!(edges.len(), 36, "a box: 18 edges, each in both directions");
    for (&(a, b), &n) in &edges {
        assert_eq!((n, edges.get(&(b, a))), (1, Some(&1)), "edge used once in each direction");
    }
}
