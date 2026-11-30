// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Tests for `.ifcZIP` container unwrapping (issue #1494).

use super::*;
use std::io::Write;
use zip::write::{SimpleFileOptions, ZipWriter};

const STEP: &str = "ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;";
const BIG: u64 = 512 * 1024 * 1024;

/// Build an in-memory zip from `(name, content)` pairs (Stored so declared
/// uncompressed sizes are exact for the zip-bomb test).
fn make_zip(entries: &[(&str, &str)]) -> Vec<u8> {
    make_zip_with(entries, zip::CompressionMethod::Stored)
}

fn make_zip_with(entries: &[(&str, &str)], method: zip::CompressionMethod) -> Vec<u8> {
    let mut buf = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut buf);
        let opts = SimpleFileOptions::default().compression_method(method);
        for (name, content) in entries {
            zip.start_file(*name, opts).unwrap();
            zip.write_all(content.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    buf.into_inner()
}

fn model(zip: &[u8], max_bytes: u64) -> String {
    String::from_utf8(unwrap_ifczip(zip, max_bytes).unwrap().into_owned()).unwrap()
}

#[test]
fn passes_bytes_that_are_not_a_zip_through_borrowed() {
    let out = unwrap_ifczip(STEP.as_bytes(), 0).unwrap();
    assert!(matches!(out, Cow::Borrowed(b) if b == STEP.as_bytes()));
    // A gzip stream is not a zip either: the caller owns that transport.
    assert!(matches!(unwrap_ifczip(&[0x1f, 0x8b, 0, 0], 0).unwrap(), Cow::Borrowed(_)));
}

#[test]
fn extracts_the_single_model_entry() {
    assert_eq!(model(&make_zip(&[("model.ifc", STEP)]), BIG), STEP);
}

#[test]
fn matches_ifcxml_case_insensitively_from_a_nested_path() {
    assert_eq!(model(&make_zip(&[("nested/dir/Model.IFCXML", "<ifcXML/>")]), BIG), "<ifcXML/>");
}

#[test]
fn ignores_referenced_resources_alongside_the_model() {
    let zip = make_zip(&[("model.ifc", STEP), ("resources/texture.png", "not-a-png")]);
    assert_eq!(model(&zip, BIG), STEP);
}

/// #2812: a Finder-made archive carries `__MACOSX/._model.ifc` beside the
/// model; it is a sidecar, not a second model.
#[test]
fn ignores_a_macos_sidecar_beside_the_model() {
    let zip = make_zip(&[("model.ifc", STEP), ("__MACOSX/._model.ifc", "sidecar")]);
    assert_eq!(model(&zip, BIG), STEP);
}

/// Set the "encrypted" general-purpose flag (bit 0) on the entry named
/// `name`, in its local header (flags at +6) and central record (flags at +8).
fn mark_encrypted(mut zip: Vec<u8>, name: &str) -> Vec<u8> {
    // (signature, flags offset, name-length offset, name offset)
    for (sig, flags_at, len_at, name_at) in [([0x50u8, 0x4b, 0x03, 0x04], 6, 26, 30), ([0x50, 0x4b, 0x01, 0x02], 8, 28, 46)] {
        let names = |p: usize| {
            let len = usize::from(u16::from_le_bytes([zip[p + len_at], zip[p + len_at + 1]]));
            zip.get(p + name_at..p + name_at + len) == Some(name.as_bytes())
        };
        let pos = (0..zip.len().saturating_sub(name_at))
            .find(|&p| zip[p..p + 4] == sig && names(p))
            .expect("record for the entry");
        zip[pos + flags_at] |= 1;
    }
    zip
}

/// An encrypted entry refuses the archive even when it is a resource the
/// unwrap would never read: the browser's JSZip refuses any encrypted entry
/// while reading the central directory, and the two loaders must agree on
/// what they accept.
#[test]
fn an_encrypted_entry_refuses_the_archive_as_the_browser_does() {
    let refused = |zip: &[u8]| {
        let err = unwrap_ifczip(zip, BIG).unwrap_err();
        assert!(matches!(&err, IfcZipError::Corrupt(m) if m.contains("Password required")), "{err:?}");
    };
    refused(&mark_encrypted(make_zip(&[("model.ifc", STEP), ("docs/private.pdf", "secret")]), "docs/private.pdf"));
    refused(&mark_encrypted(make_zip(&[("model.ifc", STEP)]), "model.ifc"));
}

#[test]
fn rejects_an_archive_with_no_model_entry() {
    let err = unwrap_ifczip(&make_zip(&[("readme.txt", "hello")]), BIG).unwrap_err();
    assert_eq!(err, IfcZipError::NoModel);
    assert!(err.to_string().contains("no .ifc/.ifcxml entry"));
}

#[test]
fn rejects_an_archive_with_multiple_model_entries() {
    let err = unwrap_ifczip(&make_zip(&[("a.ifc", STEP), ("b.ifc", STEP)]), BIG).unwrap_err();
    assert_eq!(err, IfcZipError::MultipleModels(vec!["a.ifc".into(), "b.ifc".into()]));
    assert!(err.to_string().contains("expected exactly one"));
}

#[test]
fn rejects_an_entry_over_the_size_ceiling() {
    let err = unwrap_ifczip(&make_zip(&[("model.ifc", STEP)]), 10).unwrap_err();
    assert_eq!(err, IfcZipError::TooLarge { max_bytes: 10 });
}

#[test]
fn a_truncated_archive_is_corrupt() {
    let zip = make_zip(&[("model.ifc", STEP)]);
    let err = unwrap_ifczip(&zip[..zip.len() / 2], BIG).unwrap_err();
    assert!(matches!(&err, IfcZipError::Corrupt(m) if m.starts_with("Failed to read .ifcZIP archive")), "{err:?}");
}

/// Patch the 4-byte little-endian "uncompressed size" field in both the
/// local file header (offset 22 from `PK\x03\x04`) and the central directory
/// record (offset 24 from `PK\x01\x02`) of a single-entry Stored archive, so
/// the archive's DECLARED size disagrees with the ACTUAL bytes. It isolates
/// the two independent guards in `unwrap_ifczip`: the up-front reject on
/// `entry.size()` and the bound on the bytes actually read.
fn lie_about_uncompressed_size(mut zip: Vec<u8>, declared_size: u32) -> Vec<u8> {
    let local_sig = [0x50, 0x4b, 0x03, 0x04];
    let central_sig = [0x50, 0x4b, 0x01, 0x02];
    let local_pos = zip.windows(4).position(|w| w == local_sig).expect("local file header signature");
    let central_pos = zip.windows(4).position(|w| w == central_sig).expect("central directory signature");
    zip[local_pos + 22..local_pos + 26].copy_from_slice(&declared_size.to_le_bytes());
    zip[central_pos + 24..central_pos + 28].copy_from_slice(&declared_size.to_le_bytes());
    zip
}

/// The declared-size guard alone: the header claims a huge entry while the
/// stored bytes are tiny, so only the check before decompression can catch
/// it. Found by mutation testing: disabling that check left every other test
/// green, because a well-formed archive's declared and actual sizes agree.
#[test]
fn declared_size_guard_fires_even_when_actual_bytes_are_small() {
    let content = "tiny";
    // Sanity: an honest archive of this content is admitted under the same
    // ceiling, so a refusal below is the lie, not the content.
    assert_eq!(model(&make_zip(&[("model.ifc", content)]), 1_000), content);
    let lying_zip = lie_about_uncompressed_size(make_zip(&[("model.ifc", content)]), 5_000_000);
    assert_eq!(unwrap_ifczip(&lying_zip, 1_000).unwrap_err(), IfcZipError::TooLarge { max_bytes: 1_000 });
}

#[test]
fn extracts_a_deflate_compressed_model_entry() {
    // Real buildingSMART containers are DEFLATE-compressed, not Stored: a
    // mis-wired `deflate` feature fails here instead of in production.
    let zip = make_zip_with(&[("model.ifc", STEP)], zip::CompressionMethod::Deflated);
    assert_eq!(model(&zip, BIG), STEP);
}

/// #7744: an entry whose header UNDERSTATES its size. zip 9 fails the read
/// as soon as it passes the declared size, so a header that disagrees with
/// its content is a corrupt archive naming the cause, on both sides of the
/// ceiling. No byte past the declared size is ever returned.
#[test]
fn understated_entry_size_is_corrupt_naming_the_header_mismatch() {
    for (actual, ceiling) in [(2_000usize, 1_000u64), (50, 1_000)] {
        let content = "x".repeat(actual);
        let lying_zip = lie_about_uncompressed_size(make_zip(&[("model.ifc", &content)]), 10);
        let err = unwrap_ifczip(&lying_zip, ceiling).unwrap_err();
        assert!(
            matches!(&err, IfcZipError::Corrupt(m) if m.contains("declared uncompressed size")),
            "{actual} bytes under a 10-byte header (ceiling {ceiling}) must name the header, got {err:?}"
        );
    }
}

// `is_apple_double` (#2812).
// macOS Finder writes `__MACOSX/._<name>` beside each entry when
// compressing, keeping the original extension - so it matched the .ifc
// filter and every Mac-made archive was rejected as containing two models
// (#2812).
#[test]
fn recognises_the_macosx_directory_sidecar() {
    assert!(is_apple_double("__MACOSX/._model.ifc"));
    assert!(is_apple_double("project/__MACOSX/._model.ifc"));
}

// Several unzip/rezip round trips drop the directory but keep the sidecar
// next to its original, so the prefix alone is not enough.
#[test]
fn recognises_a_bare_sidecar_beside_its_original() {
    assert!(is_apple_double("._model.ifc"));
    assert!(is_apple_double("project/._model.ifc"));
}

// The ambiguity error exists for a reason: skipping sidecars must not skip
// a real second model, including one in a folder or one whose name merely
// contains the marker.
#[test]
fn leaves_genuine_models_alone() {
    assert!(!is_apple_double("model.ifc"));
    assert!(!is_apple_double("project/model.ifc"));
    assert!(!is_apple_double("nested/b.ifc"));
    // A file NAMED after the marker is still content.
    assert!(!is_apple_double("__MACOSX_backup.ifc"));
    // ...and so is a real model inside a folder called `__MACOSX`. The
    // sidecar test is the basename; matching the directory would drop it.
    assert!(!is_apple_double("__MACOSX/model.ifc"));
    // ...and `._` INSIDE a name is not a sidecar prefix: only a basename
    // that STARTS with it is.
    assert!(!is_apple_double("v1._final.ifc"));
}
