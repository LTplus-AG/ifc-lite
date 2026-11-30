// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `.ifcZIP` input (issue #1494): a buildingSMART container is a plain zip
//! archive wrapping one `.ifc` / `.ifcxml` model, optionally beside
//! referenced resources (textures, documents), which are not extracted.
//!
//! The rule is the TypeScript `unwrapIfcZip`'s (`packages/parser/src/ifczip.ts`)
//! and the server's upload path calls this function: exactly one model
//! entry, macOS AppleDouble sidecars (`._name`) ignored, the decompressed
//! size bounded before and during the read. [`process`](crate::process)
//! takes the unwrapped bytes; it cannot fail, and every call that follows
//! it (symbolic data, the data model) needs the same bytes.

use std::borrow::Cow;
use std::fmt;
use std::io::{Cursor, Read};

/// The zip local-file-header signature, `PK\x03\x04`.
const ZIP_MAGIC: [u8; 4] = [0x50, 0x4b, 0x03, 0x04];

/// The TypeScript loader's ceiling on the decompressed model (4 GiB), for a
/// caller with no budget of its own.
pub const IFCZIP_MAX_MODEL_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// Why [`unwrap_ifczip`] refused an archive.
#[non_exhaustive]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IfcZipError {
    /// The archive, an entry or an entry name could not be read. The message
    /// names which, and the zip reader's reason.
    Corrupt(String),
    /// No `.ifc` / `.ifcxml` entry.
    NoModel,
    /// More than one model entry; their names, in archive order.
    MultipleModels(Vec<String>),
    /// The model entry decompresses past `max_bytes`, by its declared size
    /// or by the bytes actually read.
    #[non_exhaustive]
    TooLarge {
        /// The ceiling the caller passed.
        max_bytes: u64,
    },
}

impl fmt::Display for IfcZipError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Corrupt(message) => f.write_str(message),
            Self::NoModel => {
                f.write_str("This .ifcZIP archive contains no .ifc/.ifcxml entry — nothing to parse.")
            }
            Self::MultipleModels(names) => write!(
                f,
                "This .ifcZIP archive contains {} model files ({}) — expected exactly one.",
                names.len(),
                names.join(", ")
            ),
            Self::TooLarge { max_bytes } => {
                write!(f, "The .ifcZIP model entry decompresses past {max_bytes} bytes.")
            }
        }
    }
}

impl std::error::Error for IfcZipError {}

/// The model bytes of `bytes`: borrowed unchanged when they do not start
/// with the zip signature (plain STEP, gzip, anything else), the single
/// model entry's decompressed bytes when they do.
///
/// `max_bytes` bounds the decompressed entry (zip-bomb guard): its declared
/// size is checked before anything is inflated, and the read stops one byte
/// past the ceiling, so a header that understates the size cannot either.
pub fn unwrap_ifczip(bytes: &[u8], max_bytes: u64) -> Result<Cow<'_, [u8]>, IfcZipError> {
    if !bytes.starts_with(&ZIP_MAGIC) {
        return Ok(Cow::Borrowed(bytes));
    }
    let corrupt = |what: &str, e: zip::result::ZipError| IfcZipError::Corrupt(format!("{what}: {e}"));
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| corrupt("Failed to read .ifcZIP archive", e))?;

    let mut candidates: Vec<(usize, String)> = Vec::new();
    for i in 0..archive.len() {
        // Every entry is opened, as JSZip does in the browser: an encrypted
        // or broken resource refuses the archive on both sides alike.
        let entry = archive.by_index(i).map_err(|e| corrupt("Corrupt .ifcZIP entry", e))?;
        if entry.is_dir() {
            continue;
        }
        // zip 9 decodes the name on demand (UTF-8, else CP437) and can refuse it.
        let name = entry.name().map_err(|e| corrupt("Corrupt .ifcZIP entry name", e))?;
        let lower = name.to_ascii_lowercase();
        if (lower.ends_with(".ifc") || lower.ends_with(".ifcxml")) && !is_apple_double(&name) {
            candidates.push((i, name.to_string()));
        }
    }
    let index = match candidates.as_slice() {
        [] => return Err(IfcZipError::NoModel),
        [(index, name)] => {
            tracing::info!(entry = %name, "Unwrapping .ifcZIP model entry");
            *index
        }
        _ => return Err(IfcZipError::MultipleModels(candidates.into_iter().map(|(_, name)| name).collect())),
    };

    let mut entry = archive.by_index(index).map_err(|e| corrupt("Corrupt .ifcZIP entry", e))?;
    let too_large = IfcZipError::TooLarge { max_bytes };
    // The declared size first, before inflating anything; then the read
    // itself, in case the header lies.
    if entry.size() > max_bytes {
        return Err(too_large);
    }
    let mut model = Vec::new();
    entry
        .by_ref()
        .take(max_bytes.saturating_add(1))
        .read_to_end(&mut model)
        .map_err(|e| IfcZipError::Corrupt(format!("Failed to decompress .ifcZIP entry: {e}")))?;
    if model.len() as u64 > max_bytes {
        return Err(too_large);
    }
    Ok(Cow::Owned(model))
}

/// Whether an archive entry is a macOS AppleDouble sidecar (`._<name>`,
/// usually under `__MACOSX/`) rather than content (#2812).
///
/// The test is the BASENAME, not the directory: `._` is what makes a file a
/// sidecar, and a user's archive may genuinely hold a folder named
/// `__MACOSX`. Mirrors `APPLE_DOUBLE_RE` in `packages/parser/src/ifczip.ts`;
/// the two must agree, or an archive the browser accepts is refused here.
fn is_apple_double(name: &str) -> bool {
    name.rsplit('/').next().is_some_and(|base| base.starts_with("._"))
}

#[cfg(test)]
#[path = "ifczip_tests.rs"]
mod tests;
