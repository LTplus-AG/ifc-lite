// SPDX-License-Identifier: MPL-2.0
//! Reading ahead saves the walk its decoding and changes nothing it decides.
use super::*;
use crate::element::StyleSource;
use ifc_lite_core::build_entity_index;
use std::fmt::Write as _;

const JOBS: u32 = 150;

/// Every sixth product maps #60 (its leaf #61 is styled), maps #70 (unstyled),
/// maps #80 (its leaf is refused), has a styled item of its own, a refused one
/// before a styled one, or a representation that does not exist.
fn model() -> String {
    let mut content = String::from(
        "#61=IFCBLOCK($,1.,1.,1.);#62=IFCSHAPEREPRESENTATION($,'Body','CSG',(#71,#61));#60=IFCREPRESENTATIONMAP($,#62);\
         #71=IFCBLOCK($,2.,1.,1.);#72=IFCSHAPEREPRESENTATION($,'Body','CSG',(#71));#70=IFCREPRESENTATIONMAP($,#72);\
         #81=IFCBLOCK($,1.E999,1.,1.);#82=IFCSHAPEREPRESENTATION($,'Body','CSG',(#81));#80=IFCREPRESENTATIONMAP($,#82);\
         #90=IFCBLOCK($,3.,1.,1.);#91=IFCBLOCK($,1.E999,2.,1.);",
    );
    for n in 0..JOBS {
        let id = 1000 + 10 * n;
        let items = match n % 6 {
            3 => "#90",
            4 => "#91,#90",
            _ => "#MAP",
        };
        let items = items.replace("MAP", &(id + 3).to_string());
        let map = [60, 70, 80][n as usize % 3];
        let representation = if n % 6 == 5 { 5 } else { id + 2 };
        writeln!(
            content,
            "#{}=IFCMAPPEDITEM(#{map},$);#{}=IFCSHAPEREPRESENTATION($,'Body','X',({items}));\
             #{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{representation}));#{id}=IFCWALL('g{n}',$,'w{n}',$,$,$,#{},$);",
            id + 3, id + 2, id + 1, id + 1,
        )
        .unwrap();
    }
    content
}

fn jobs(decoder: &EntityDecoder) -> Vec<EntityJob> {
    (0..JOBS)
        .map(|n| {
            let id = 1000 + 10 * n;
            let mut job = EntityJob::new(id, IfcType::IfcWall, 0, 0);
            job.set_identity(&decoder.read_ahead(id).expect("a readable product"));
            job
        })
        .collect()
}

/// Colour, its source and the layer of every job, and the refused records.
fn appearances(content: &str, ahead: bool, layers: bool, chunk: usize) -> (Vec<String>, Vec<u32>) {
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content)).with_strict_reals();
    let styled = |id, red| (id, GeometryStyleInfo::from_color([red, 0.5, 0.5, 1.]));
    // The second chunk on sees another style index, as after the deferred replay.
    let indexes: [Styles; 2] = [
        [styled(90, 0.25)].into_iter().collect(),
        [styled(90, 0.75), styled(61, 0.5)].into_iter().collect(),
    ];
    let assigned = [(61, "leaf".to_string()), (72, "source".to_string())].into_iter().collect();
    let materials = [(1010, [0.1, 0.2, 0.3, 1.])].into_iter().collect();
    let mut resolver = AppearanceResolver::new(materials, assigned, layers);
    let mut jobs = jobs(&decoder);
    for (n, jobs) in jobs.chunks_mut(chunk).enumerate() {
        let styles = &indexes[n.min(1)];
        if ahead {
            resolver.read_ahead(jobs, styles, &mut decoder);
        }
        jobs.iter_mut().for_each(|job| resolver.resolve(job, styles, &mut decoder));
    }
    let mut refused = decoder.refused_record_ids();
    refused.sort_unstable();
    let seen = jobs.iter().map(|job| {
        let source = match job.element_style {
            StyleSource::Style(id) => format!("#{id}"),
            StyleSource::Unstyled => "unstyled".into(),
            StyleSource::Unavailable => "none".into(),
        };
        format!("#{} {:?} {source} {:?}", job.id, job.element_color, job.metadata.presentation_layer)
    });
    (seen.collect(), refused)
}

#[test]
fn reading_ahead_changes_no_colour_layer_or_refusal() {
    let content = model();
    for layers in [false, true] {
        for chunk in [7, 100, 1000] {
            let expected = appearances(&content, false, layers, chunk);
            assert_eq!(appearances(&content, true, layers, chunk), expected, "layers {layers}, chunk {chunk}");
            assert_eq!(expected.1, [81, 91], "both refused leaves are counted");
        }
    }
}

#[test]
fn the_walk_finds_its_records_in_the_cache() {
    let content = model();
    let mut decoder = EntityDecoder::with_index(content.as_str(), build_entity_index(content.as_str())).with_strict_reals();
    let styles: Styles = [(90, GeometryStyleInfo::from_color([1.; 4]))].into_iter().collect();
    let jobs = jobs(&decoder);
    let resolver = AppearanceResolver::new(Default::default(), Default::default(), false);
    resolver.read_ahead(&jobs, &styles, &mut decoder);
    let kept = |id: u32| decoder.get_cached(id).is_some();
    // Two products of each kind of source, the sources, and their leaves.
    for id in [1001, 1002, 1003, 1061, 1062, 1063, 60, 62, 61, 70, 72, 71, 80, 82] {
        assert!(kept(id), "#{id}");
    }
    assert!(!kept(90), "a styled item is not read");
    assert!(!kept(81) && !kept(91), "a refused record is left to the walk");
    assert!(decoder.refused_record_ids().is_empty());
}
