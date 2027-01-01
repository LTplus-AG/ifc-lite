// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(not(target_arch = "wasm32"))]

//! #16045: opening from a path gives the bytes and the result of reading it.

use ifc_lite_processing::{
    determinism::FIXTURE_IFC, process, process_path, result_fingerprint, MappedSource, MeshData, OnBatch,
    ProcessingRequest, ProcessingResult,
};
use std::{io, path::PathBuf};

/// The whole result but its timings. The point-cache counters are cleared: two
/// workers can miss on one shape at once, so they follow the schedule.
fn fingerprint(mut result: ProcessingResult) -> String {
    (result.stats.point_cache_hits, result.stats.point_cache_misses) = (0, 0);
    result_fingerprint(&result, false)
}

/// A file in the temp directory, removed when the test ends.
struct TempFile(PathBuf);

impl TempFile {
    fn new(name: &str, bytes: &[u8]) -> Self {
        let path = std::env::temp_dir().join(format!("ifc-lite-16045-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).expect("write the temp file");
        Self(path)
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[test]
fn a_regular_file_is_mapped_and_holds_the_file_bytes() {
    // Not a whole number of pages: the last page is only partly file.
    let bytes: Vec<u8> = (0..70_001u32).map(|i| i as u8).collect();
    let file = TempFile::new("bytes", &bytes);
    // SAFETY: only this test knows the file, and it does not change it.
    let source = unsafe { MappedSource::open(&file.0) }.unwrap();
    assert_eq!(&source[..], &bytes[..]);
    assert_eq!(AsRef::<[u8]>::as_ref(&source), &bytes[..]);
    assert_eq!(source.is_mapped(), cfg!(unix));
}

#[test]
fn the_mapping_outlives_the_directory_entry_and_moves_between_threads() {
    let file = TempFile::new("unlinked", b"ISO-10303-21;");
    // SAFETY: as above; removing the name does not change the file.
    let source = unsafe { MappedSource::open(&file.0) }.unwrap();
    drop(file);
    std::thread::spawn(move || assert_eq!(&source[..], b"ISO-10303-21;")).join().unwrap();
}

#[test]
fn an_empty_file_is_read_and_a_missing_one_is_an_error() {
    let file = TempFile::new("empty", b"");
    // SAFETY: as above.
    let source = unsafe { MappedSource::open(&file.0) }.unwrap();
    assert!(source.is_empty() && !source.is_mapped());
    // SAFETY: there is no file.
    let missing = unsafe { MappedSource::open(file.0.with_extension("none")) };
    assert_eq!(missing.err().map(|e| e.kind()), Some(io::ErrorKind::NotFound));
}

/// A pipe reports length zero, so its bytes have to come from reading.
#[cfg(unix)]
#[test]
fn a_pipe_is_read_to_its_end() {
    use std::{io::Write, os::unix::ffi::OsStrExt};
    let path = std::env::temp_dir().join(format!("ifc-lite-16045-{}-pipe", std::process::id()));
    // Left over when an earlier run with this process id was killed.
    let _ = std::fs::remove_file(&path);
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    // SAFETY: `c` is a NUL-terminated path.
    assert_eq!(unsafe { libc::mkfifo(c.as_ptr(), 0o600) }, 0);
    let pipe = TempFile(path);
    let to = pipe.0.clone();
    let writer = std::thread::spawn(move || {
        std::fs::OpenOptions::new().write(true).open(to).unwrap().write_all(b"DATA;").unwrap();
    });
    // SAFETY: nothing is mapped for a pipe.
    let source = unsafe { MappedSource::open(&pipe.0) }.unwrap();
    writer.join().unwrap();
    assert_eq!(&source[..], b"DATA;");
    assert!(!source.is_mapped());
}

#[test]
fn process_path_matches_process_over_the_read_bytes() {
    let file = TempFile::new("model.ifc", FIXTURE_IFC.as_bytes());
    let req = ProcessingRequest::full_pass();
    // SAFETY: as above.
    let mapped = unsafe { process_path(&file.0, &req, &mut ()) }.unwrap();
    let read = process(&std::fs::read(&file.0).unwrap(), &req, &mut ());
    assert!(!read.meshes.is_empty());
    assert_eq!(fingerprint(mapped), fingerprint(read));
}

#[test]
fn a_streaming_request_hands_over_every_mesh_and_keeps_none() {
    let full = process(FIXTURE_IFC.as_bytes(), &ProcessingRequest::full_pass(), &mut ());
    let mut streamed: Vec<MeshData> = Vec::new();
    let mut sink = OnBatch::new(|meshes: &[MeshData], _, _| streamed.extend_from_slice(meshes));
    let mut result = process(FIXTURE_IFC.as_bytes(), &ProcessingRequest::streaming(), &mut sink);
    assert!(result.meshes.is_empty() && result.instances.is_empty());
    assert_eq!(result.stats.total_meshes, full.meshes.len());
    // Put the delivered meshes back: nothing but their owner may differ.
    result.meshes = streamed;
    assert_eq!(fingerprint(result), fingerprint(full));
}
