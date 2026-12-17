// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `contentGeneration` (#13914): the main-thread stream holds its source across
//! yields and trusts a `*FromSource` batch only while this number is unchanged,
//! so every content replacement or clear must move it and a batch must not.

use crate::api::IfcAPI;

const COLUMN_IFC: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('gen.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCDIRECTION((0.,0.,1.));
#3=IFCDIRECTION((1.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);
#5=IFCLOCALPLACEMENT($,#4);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,1.);
#11=IFCEXTRUDEDAREASOLID(#10,#4,#2,3.);
#12=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#11));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#14=IFCCOLUMN('0001',$,'Col1',$,$,#5,#13,$);
ENDSEC;
END-ISO-10303-21;
";

fn column_job() -> [u32; 3] {
    let start = COLUMN_IFC.find("#14=").expect("column present");
    let end = COLUMN_IFC[start..].find(';').expect("semicolon") + start + 1;
    [14, start as u32, end as u32]
}

fn mesh_from_source(api: &IfcAPI) -> usize {
    api.process_geometry_batch_from_source(
        &column_job(), 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    ).len()
}

/// Assert `contentGeneration` moved since `before`, and return the new value.
fn moved(api: &IfcAPI, before: f64, what: &str) -> f64 {
    let now = api.content_generation();
    assert_ne!(now, before, "{what} must move contentGeneration");
    now
}

#[test]
fn content_generation_moves_on_every_replace_or_clear_and_never_on_a_batch() {
    let api = IfcAPI::new();
    let mut seen = api.content_generation();

    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    seen = moved(&api, seen, "setSourceBytes");

    assert_eq!(mesh_from_source(&api), 1, "the held source meshes the column");
    assert_eq!(mesh_from_source(&api), 1);
    assert_eq!(api.content_generation(), seen, "a FromSource batch must not move it");

    api.set_entity_index(&[14], &[0], &[1]).expect("matching columns");
    seen = moved(&api, seen, "an entity-index install");

    api.clear_pre_pass_cache();
    moved(&api, seen, "clearPrePassCache");
    assert_eq!(mesh_from_source(&api), 0, "a cleared source meshes nothing, which is what the stream must detect");
}

fn mesh_with_data(api: &IfcAPI) -> usize {
    api.process_geometry_batch(
        COLUMN_IFC.as_bytes(), &column_job(), 1.0, 0.0, 0.0, 0.0, false,
        &[], &[], &[], &[], &[], None, None, None, None,
    ).len()
}

/// The real entity index of `COLUMN_IFC`: id, start and length of every record.
fn column_index() -> (Vec<u32>, Vec<u32>, Vec<u32>) {
    let (mut ids, mut starts, mut lengths) = (Vec::new(), Vec::new(), Vec::new());
    let mut offset = 0;
    for line in COLUMN_IFC.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix('#') {
            let id = rest[..rest.find('=').expect("record")].parse().expect("id");
            ids.push(id);
            starts.push(offset as u32);
            lengths.push((line.find(';').expect("semicolon") + 1) as u32);
        }
        offset += line.len();
    }
    (ids, starts, lengths)
}

#[test]
fn source_token_tracks_the_held_file_and_release_drops_only_the_holders_own() {
    let api = IfcAPI::new();
    assert!(!api.has_source_bytes());
    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let stale = api.source_token();
    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let own = api.source_token();
    assert_ne!(own, stale, "a replaced file gets a new token");

    let (ids, starts, lengths) = column_index();
    api.set_entity_index(&ids, &starts, &lengths).expect("matching columns");
    assert_eq!(api.source_token(), own, "an index install keeps the file and its token");
    assert_eq!(mesh_with_data(&api), 1);
    let generation = api.content_generation();

    api.release_source_bytes(stale);
    assert!(api.has_source_bytes(), "a superseded token leaves the newer file held");
    assert_eq!(mesh_from_source(&api), 1);

    api.release_source_bytes(own);
    assert!(!api.has_source_bytes(), "the holder's own file is gone");
    assert_ne!(api.source_token(), own, "a released file's token moves");
    // Every derived clear (index, finishes) moves the generation, so an
    // unchanged one shows the release touched nothing but the file.
    assert_eq!(api.content_generation(), generation, "the release clears nothing derived");
    assert_eq!(mesh_from_source(&api), 0);

    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let held = api.source_token();
    let generation = api.content_generation();
    // The first step of every pre-pass (and of `setEntityIndex`): it replaces
    // derived content but keeps the held file, so only the generation moves.
    api.begin_content_install();
    assert_ne!(api.content_generation(), generation, "a pre-pass install moves the generation");
    assert_eq!(api.source_token(), held, "a pre-pass install keeps the file and its token");
    assert!(api.has_source_bytes());

    api.clear_pre_pass_cache();
    assert_ne!(api.source_token(), held, "a cleared file's token moves");

    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let (held, generation) = (api.source_token(), api.content_generation());
    api.sparse_begin(Vec::new(), 65_536);
    assert!(!api.has_source_bytes(), "an out-of-core session drops the held file");
    assert_ne!(api.source_token(), held, "sparseBegin moves the token");
    assert_ne!(api.content_generation(), generation, "sparseBegin moves the generation");
}

#[test]
fn release_source_bytes_ignores_tokens_that_never_identified_the_file() {
    let api = IfcAPI::new();
    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let held = api.source_token();
    for bogus in [f64::NAN, held + 0.5, held + 1.0, -1.0] {
        api.release_source_bytes(bogus);
        assert!(api.has_source_bytes(), "token {bogus} must not drop the file");
    }
    assert_eq!(api.source_token(), held, "an ignored release leaves the token");
}

#[test]
fn a_pre_pass_over_the_held_file_needs_no_second_copy_and_keeps_it() {
    let api = IfcAPI::new();
    assert_eq!(api.build_prepass_once_from_source_data().simple_jobs.len(), 0, "no held file, no jobs");

    api.set_source_bytes(COLUMN_IFC.as_bytes().to_vec());
    let (token, generation) = (api.source_token(), api.content_generation());
    let pre = api.build_prepass_once_from_source_data();
    let jobs = pre.simple_jobs.len() + pre.complex_jobs.len();
    assert_eq!(jobs, 1, "the held column is the one geometry job");
    assert_ne!(api.content_generation(), generation, "it installs content like any pre-pass");
    assert_eq!(api.source_token(), token, "and keeps the held file it read");
    assert_eq!(mesh_from_source(&api), 1);
}
