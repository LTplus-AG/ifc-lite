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

fn jobs(content: &str) -> Vec<EntityJob> {
    let index = build_entity_index(content);
    let job = |n| {
        let id = 1000 + 10 * n;
        EntityJob::new(id, IfcType::IfcWall, index[&id].0, index[&id].1)
    };
    (0..JOBS).map(job).collect()
}

fn lenient(content: &str) -> EntityDecoder<'_> {
    EntityDecoder::with_index(content, build_entity_index(content))
}

/// Colour, its source and the layer of every job, and the refused records.
fn appearances(content: &str, ahead: bool, layers: bool, chunk: usize) -> (Vec<String>, Vec<u32>) {
    let mut decoder = lenient(content).with_strict_reals();
    let identity = lenient(content);
    let styled = |id, red| (id, GeometryStyleInfo::from_color([red, 0.5, 0.5, 1.]));
    // The second chunk on sees another style index, as after the deferred replay.
    let indexes: [Styles; 2] = [
        [styled(90, 0.25)].into_iter().collect(),
        [styled(90, 0.75), styled(61, 0.5)].into_iter().collect(),
    ];
    let assigned = [(61, "leaf".to_string()), (72, "source".to_string())].into_iter().collect();
    let materials = [(1010, [0.1, 0.2, 0.3, 1.])].into_iter().collect();
    let mut resolver = AppearanceResolver::new(materials, assigned, layers);
    let mut jobs = jobs(content);
    for (n, jobs) in jobs.chunks_mut(chunk).enumerate() {
        let styles = &indexes[n.min(1)];
        if ahead {
            resolver.read_ahead(jobs, styles, || lenient(content), &mut decoder);
        }
        for job in jobs.iter_mut() {
            match ahead {
                true => job.lend_records(&mut decoder),
                false => job.set_identity(&identity.decode_at_uncached(job.start, job.end).unwrap()),
            }
            resolver.resolve(job, styles, &mut decoder);
        }
    }
    let mut refused = decoder.refused_record_ids();
    refused.sort_unstable();
    let seen = jobs.iter().map(|job| {
        let source = match job.element_style {
            StyleSource::Style(id) => format!("#{id}"),
            StyleSource::Unstyled => "unstyled".into(),
            StyleSource::Unavailable => "none".into(),
        };
        format!("#{} {:?} {source} {:?}", job.id, job.element_color, job.metadata)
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

fn kept(job: &EntityJob) -> std::sync::MutexGuard<'_, JobRecords> {
    job.records.lock().unwrap()
}

/// Read ahead with only #90 styled. Returns the jobs and the walk's decoder.
fn read(content: &str) -> (Vec<EntityJob>, EntityDecoder<'_>) {
    let mut decoder = lenient(content).with_strict_reals();
    let styles: Styles = [(90, GeometryStyleInfo::from_color([1.; 4]))].into_iter().collect();
    let mut jobs = jobs(content);
    let resolver = AppearanceResolver::new(Default::default(), Default::default(), false);
    resolver.read_ahead(&mut jobs, &styles, || lenient(content), &mut decoder);
    (jobs, decoder)
}

#[test]
fn a_job_keeps_its_own_records_and_the_walk_the_shared_ones() {
    let content = model();
    let (jobs, decoder) = read(&content);
    let own = |job: &EntityJob| -> Vec<u32> { kept(job).own.iter().flat_map(|own| own.iter().map(|e| e.id)).collect() };
    // Per kind of product, in the order they are read. The styled #90 is not
    // read, the refused #91 and #81 are left to the walk, #5 does not exist.
    for (n, expected) in [&[1001, 1002, 1003][..], &[1011, 1012, 1013], &[1021, 1022, 1023], &[1031, 1032], &[1041, 1042], &[1051]]
        .iter()
        .enumerate()
    {
        assert_eq!(own(&jobs[n]), *expected, "product {n}");
        assert_eq!(kept(&jobs[n]).product.as_ref().map(|e| e.id), Some(jobs[n].id));
    }
    let shared = |id: u32| decoder.get_cached(id).is_some();
    for id in [60, 62, 61, 70, 72, 71, 80, 82] {
        assert!(shared(id), "#{id}");
    }
    assert!(!shared(81) && !shared(1001), "neither a refused nor a product's own record");
    assert!(decoder.refused_record_ids().is_empty());
}

#[test]
fn a_worker_gets_the_records_it_would_read() {
    // A door may state a height f64 cannot hold: a strict decoder admits it.
    let content = model().replace("#1000=IFCWALL('g0',$,'w0',$,$,$,#1001,$);", "#1000=IFCDOOR('g0',$,'w0',$,$,$,#1001,$,1.E999,1.);");
    assert!(content.contains("IFCDOOR"));
    let (jobs, _) = read(&content);
    for job in &jobs[..6] {
        let mut worker = lenient(&content).with_strict_reals();
        let mut alone = lenient(&content).with_strict_reals();
        let product = job.hand_over_records(&mut worker).expect("a kept product");
        let left = std::mem::take(&mut *kept(job));
        assert!(left.product.is_none() && left.own.is_none(), "they go with the worker");
        let expected = alone.decode_at_uncached(job.start, job.end).unwrap();
        assert_eq!(format!("{product:?}"), format!("{expected:?}"));
        for id in [job.id + 1, job.id + 2, job.id + 3, 90, 91] {
            let read = |decoder: &mut EntityDecoder| decoder.decode_by_id(id).map(|e| format!("{e:?}")).map_err(|e| e.to_string());
            assert_eq!(read(&mut worker), read(&mut alone), "#{id}");
        }
        assert_eq!(worker.refused_record_ids(), alone.refused_record_ids());
        assert_eq!(worker.refused_record_ids(), [91]);
    }
}

/// Two records with one id: each job keeps the one at its own span.
#[test]
fn a_job_keeps_the_product_at_its_own_place() {
    let content = "#1=IFCWALL('first',$,$,$,$,$,$,$);#1=IFCWALL('second',$,$,$,$,$,$,$);";
    let second = content.rfind("#1").unwrap();
    let mut jobs = [
        EntityJob::new(1, IfcType::IfcWall, 0, second),
        EntityJob::new(1, IfcType::IfcWall, second, content.len()),
    ];
    let mut decoder = lenient(content);
    let resolver = AppearanceResolver::new(Default::default(), Default::default(), false);
    resolver.read_ahead(&mut jobs, &Styles::default(), || lenient(content), &mut decoder);
    let names = jobs.each_ref().map(|job| kept(job).product.as_ref().unwrap().get_string(0).unwrap().to_owned());
    assert_eq!(names, ["first", "second"]);
}

#[test]
fn a_product_with_many_items_keeps_a_short_list() {
    let mut content = String::from("#1=IFCWALL('g',$,$,$,$,$,#2,$);#2=IFCPRODUCTDEFINITIONSHAPE($,$,(#3));#3=IFCSHAPEREPRESENTATION($,'Body','CSG',(");
    let items: Vec<String> = (10..110).map(|id| format!("#{id}")).collect();
    content.push_str(&items.join(","));
    content.push_str("));");
    items.iter().for_each(|id| content.push_str(&format!("{id}=IFCBLOCK($,1.,1.,1.);")));
    let mut decoder = lenient(&content);
    let mut jobs = [EntityJob::new(1, IfcType::IfcWall, 0, content.find("#2=").unwrap())];
    let resolver = AppearanceResolver::new(Default::default(), Default::default(), false);
    resolver.read_ahead(&mut jobs, &Styles::default(), || lenient(&content), &mut decoder);
    assert_eq!(kept(&jobs[0]).own.as_ref().unwrap().len(), MAX_RECORDS);
}
