// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14634: a file can hold projects in different units. The model origin, which
//! every vertex is stored relative to, is a vote of the first 50 placements.
//! Read in the first project's units, the placements of a millimetre project
//! vote a thousand times too far out, and 32-bit vertices that far from the
//! origin are hundreds of metres coarse.
//!
//! Both projects here stand 5 km from zero, so the right origin is there
//! whichever project comes first and whichever pipeline asks.

use ifc_lite_core::{build_entity_index, find_project_ids, EntityDecoder, ProjectUnitMap};
use ifc_lite_geometry::GeometryRouter;
use ifc_lite_processing::stream_meta::{resolve_full_meta, MetaMode};
use ifc_lite_processing::{process, Batching, Features, MeshFrame, ProcessingRequest};

/// A length unit: its prefix in the file and its size in metres.
type Unit = (&'static str, f64);
const METRE: Unit = ("$", 1.0);
const MILLIMETRE: Unit = (".MILLI.", 0.001);

/// Where every wall and, 2 km further, the site of each project stands.
const WALL_X: f64 = 5_000.0;
const SITE_X: f64 = 7_000.0;

/// Projects #1 and #2 in the given units, with 20 walls in the first and 40 in
/// the second: the vote of 50 sees both. The site of project `first_site` comes
/// first in the file.
fn model(units: [Unit; 2], first_site: usize) -> String {
    let mut file = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#8));\n#8=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',());\n",
    );
    for (i, (prefix, size)) in units.into_iter().enumerate() {
        let (project, base) = (i + 1, 100 * (i + 1));
        file.push_str(&format!(
            "#{project}=IFCPROJECT('0PrOjEcTpRoJeCtPrOjE{project}',$,'P{project}',$,$,$,$,$,#{base});\n\
             #{base}=IFCUNITASSIGNMENT((#{unit}));\n#{unit}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n\
             #{point}=IFCCARTESIANPOINT(({x:?},0.,0.));\n#{axis}=IFCAXIS2PLACEMENT3D(#{point},$,$);\n\
             #{place}=IFCLOCALPLACEMENT($,#{axis});\n",
            unit = base + 1,
            point = base + 2,
            axis = base + 3,
            place = base + 4,
            x = WALL_X / size,
        ));
    }
    for i in [first_site, 1 - first_site] {
        let base = 100 * (i + 1);
        file.push_str(&format!(
            "#{site}=IFCSITE('0SiTeSiTeSiTeSiTeSiT{i}',$,'S{i}',$,$,#{place},$,$,.ELEMENT.,$,$,$,$,$);\n\
             #{point}=IFCCARTESIANPOINT(({x:?},0.,0.));\n#{axis}=IFCAXIS2PLACEMENT3D(#{point},$,$);\n\
             #{place}=IFCLOCALPLACEMENT($,#{axis});\n\
             #{rel}=IFCRELAGGREGATES('0AgGrEgAtEaGgReGaTeA{i}',$,$,$,#{project},(#{site}));\n",
            site = base + 10,
            point = base + 11,
            axis = base + 12,
            place = base + 13,
            rel = base + 14,
            project = i + 1,
            x = SITE_X / units[i].1,
        ));
    }
    for (i, walls) in [20, 40].into_iter().enumerate() {
        let base = 100 * (i + 1);
        let ids: Vec<usize> = (0..walls).map(|n| 1000 * (i + 1) + n).collect();
        for id in &ids {
            file.push_str(&format!("#{id}=IFCWALL('0WaLlWaLlWaLlWaL{id:06}',$,'W',$,$,#{},#7,$,$);\n", base + 4));
        }
        let list: Vec<String> = ids.iter().map(|id| format!("#{id}")).collect();
        file.push_str(&format!(
            "#{}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0CoNtAiNsCoNtAiNsCoN{i}',$,$,$,({}),#{});\n",
            base + 15,
            list.join(","),
            base + 10
        ));
    }
    file.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    file
}

fn decoder(content: &[u8]) -> EntityDecoder<'_> {
    EntityDecoder::with_index(content, build_entity_index(content))
}

fn units_of(content: &[u8]) -> Option<ProjectUnitMap> {
    ProjectUnitMap::resolve(content, &find_project_ids(content), &mut decoder(content))
}

/// The first site of the file: its id and byte span.
fn first_site(content: &[u8]) -> (u32, usize, usize) {
    let mut scanner = ifc_lite_core::EntityScanner::new(content);
    while let Some((id, kind, start, end)) = scanner.next_entity() {
        if kind == "IFCSITE" {
            return (id, start, end);
        }
    }
    panic!("the model has sites");
}

fn assert_near(got: [f64; 3], x: f64, what: &str) {
    let near = (got[0] - x).abs() < 1e-6 && got[1].abs() < 1e-6 && got[2].abs() < 1e-6;
    assert!(near, "{what}: {got:?}, expected {x} m on x");
}

const PAIRS: [[Unit; 2]; 2] = [[METRE, MILLIMETRE], [MILLIMETRE, METRE]];

#[test]
fn the_browser_origin_reads_every_project_in_its_own_units() {
    for units in PAIRS {
        for site_of in [0, 1] {
            let file = model(units, site_of);
            let content = file.as_bytes();
            let map = units_of(content);
            assert!(map.is_some(), "premise: {units:?} differ");
            let mut decoder = decoder(content);
            let (meta, site) =
                resolve_full_meta(MetaMode::SmallFileSingle, content, Some(1), Some(first_site(content)), map.as_ref(), &mut decoder);
            let what = format!("{units:?}, site of project {}", site_of + 1);
            assert_near(meta.frame.rtc_offset().into(), WALL_X, &what);
            assert_near(site.expect("the site has a placement"), SITE_X, &what);
            assert_eq!(meta.length_unit_scale, units[0].1, "the scale stays the first project's");
            assert_eq!(decoder.length_unit_scale(), units[0].1, "the decoder is handed back as it came");
        }
    }
}

/// Grid lines, alignments and drawings that work the frame out themselves have
/// to land where the meshes do.
#[test]
fn overlays_share_the_origin_of_the_meshes() {
    for units in PAIRS {
        let file = model(units, 0);
        let content = file.as_bytes();
        let mut decoder = decoder(content);
        let router = GeometryRouter::with_units(content, &mut decoder);
        let frame = MeshFrame::for_overlay(&router, content, &mut decoder);
        assert_near(frame.rtc_offset().into(), WALL_X, &format!("{units:?}"));
    }
}

/// The native pipeline prefers the translation of the first site, so the wall
/// vote only decides when the site stands at zero.
#[test]
fn the_native_origin_reads_every_project_in_its_own_units() {
    let origin = |file: &str| {
        let request = ProcessingRequest::default()
            .batching(Batching::new(50, 50))
            .features(Features::default().properties(false).presentation_layers(false))
            .retain_meshes(false);
        process(file.as_bytes(), &request, &mut ()).metadata.coordinate_info.origin_shift
    };
    for units in PAIRS {
        for site_of in [0, 1] {
            let file = model(units, site_of);
            assert_near(origin(&file), SITE_X, &format!("{units:?}, site of project {}", site_of + 1));
            // The first site at zero: its placement point is the first with id base + 11.
            let point = format!("#{}=IFCCARTESIANPOINT(({:?},", 100 * (site_of + 1) + 11, SITE_X / units[site_of].1);
            assert!(file.contains(&point), "premise: the site point {point}");
            let unplaced = file.replace(&point, &point.replace(&format!("{:?}", SITE_X / units[site_of].1), "0."));
            assert_near(origin(&unplaced), WALL_X, &format!("{units:?}, site at zero"));
        }
    }
}

/// All elements belong to the project whose unit geometry refuses. How far away
/// they are is then unknown, so the origin is that of a file without placements,
/// and the meta still says that the model's unit is refused if it is that one. A
/// site is an element, shape or not: one the other project keeps has a known
/// place, and the origin moves there.
#[test]
fn elements_in_a_refused_unit_alone_move_no_origin() {
    for refused in [0, 1] {
        let file = model([METRE, METRE], refused);
        let (own, other) = (refused + 1, 2 - refused);
        let unit = format!("#{own}01=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);");
        // The other project's site with the walls in it, or its walls alone.
        let its_site = (format!(",#{other},(#{other}10));"), format!(",#{own},(#{other}10));"));
        let its_walls = (format!("),#{other}10);"), format!("),#{own}10);"));
        for ((from, to), origin) in [(its_site, None), (its_walls, Some(SITE_X))] {
            assert_eq!((file.matches(&unit).count(), file.matches(&from).count()), (1, 1), "premise");
            let file = file
                .replace(&unit, &format!("#{own}01=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUBIT',#99);"))
                .replace(&from, &to);
            let content = file.as_bytes();
            let map = units_of(content).expect("a refused unit differs from metres");
            let site = Some(first_site(content));
            let meta = resolve_full_meta(MetaMode::SmallFileSingle, content, Some(1), site, Some(&map), &mut decoder(content)).0;
            match origin {
                Some(x) => assert_near(meta.frame.rtc_offset().into(), x, &format!("project {own} refused, a site beside it")),
                None => assert_eq!(meta.frame, MeshFrame::RawIfc, "project {own} refused"),
            }
            assert_eq!(meta.length_unit_refused.is_some(), refused == 0, "project {own} refused");
        }
    }
}

/// Equal units, whichever they are, need no map: the file reads as it always did.
#[test]
fn projects_in_equal_units_take_the_ordinary_path() {
    for unit in [METRE, MILLIMETRE] {
        let file = model([unit, unit], 0);
        let content = file.as_bytes();
        assert_eq!(units_of(content), None);
        let site = Some(first_site(content));
        let (meta, origin) =
            resolve_full_meta(MetaMode::SmallFileSingle, content, Some(1), site, None, &mut decoder(content));
        assert_eq!((meta.length_unit_scale, meta.plane_angle_to_radians, meta.length_unit_refused), (unit.1, 1.0, None));
        assert_near(meta.frame.rtc_offset().into(), WALL_X, "equal units");
        assert_near(origin.expect("the site has a placement"), SITE_X, "equal units");
    }
}
