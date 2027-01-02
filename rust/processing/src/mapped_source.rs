// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Open a model from a path without copying the file onto the heap (#16045).
//!
//! [`process`](crate::process) reads its source as one `&[u8]`, so the file has
//! to stay addressable for the whole pass. `std::fs::read` pays for that with
//! an anonymous buffer the size of the file. [`MappedSource`] maps the file
//! read-only instead. The pages it touches are still resident and still count
//! in peak RSS; they are clean, so the system can drop them under pressure
//! without swapping, and they are not part of the heap.

use crate::{process, ProcessingRequest, ProcessingResult, ProcessingSink};
use std::fs::File;
use std::io::{self, Read};
use std::path::Path;

/// The bytes of one file, mapped where the platform and the file allow it and
/// read into memory otherwise. Dereferences to `[u8]`, so symbolic data, the
/// data model and `unwrap_ifczip` can use the same bytes as `process`.
pub struct MappedSource(Bytes);

enum Bytes {
    #[cfg(unix)]
    Mapped(unix::Mapping),
    Owned(Vec<u8>),
}

impl MappedSource {
    /// Open `path`. A non-empty regular file on Unix is mapped. A pipe, a
    /// device, an empty file, a file system that refuses the mapping and any
    /// other platform are read into memory, so the bytes are always the same.
    ///
    /// # Safety
    ///
    /// From before this call until the value is dropped, no process may
    /// truncate or write the file. The length is read before the file is
    /// mapped, so the time between the two counts as well.
    /// Truncation makes the next read past the new end raise `SIGBUS`, which
    /// ends the process and cannot be caught as an error. A write changes
    /// bytes behind a `&[u8]`, which is undefined behaviour. The same holds
    /// for a network or removable volume that goes away. No file lock
    /// prevents any of this, so a caller that does not control the file has to
    /// use `std::fs::read`. Replacing the file by renaming another one over it
    /// is fine: the mapping keeps the old file.
    pub unsafe fn open(path: impl AsRef<Path>) -> io::Result<Self> {
        let mut file = File::open(path)?;
        #[cfg(unix)]
        {
            let meta = file.metadata()?;
            if meta.is_file() {
                // SAFETY: the caller keeps the file unchanged for as long as
                // this value, and with it the mapping, lives.
                if let Some(mapping) = unsafe { unix::Mapping::new(&file, meta.len()) } {
                    return Ok(Self(Bytes::Mapped(mapping)));
                }
            }
        }
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(Self(Bytes::Owned(bytes)))
    }

    /// Whether the file is mapped, rather than read into memory.
    pub fn is_mapped(&self) -> bool {
        match &self.0 {
            #[cfg(unix)]
            Bytes::Mapped(_) => true,
            Bytes::Owned(_) => false,
        }
    }
}

impl std::ops::Deref for MappedSource {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        match &self.0 {
            #[cfg(unix)]
            Bytes::Mapped(mapping) => mapping.bytes(),
            Bytes::Owned(bytes) => bytes,
        }
    }
}

/// For the calls that are generic over `AsRef<[u8]>`, such as the decoder and
/// symbolic data.
impl AsRef<[u8]> for MappedSource {
    fn as_ref(&self) -> &[u8] {
        self
    }
}

/// [`process`] over a [`MappedSource`]. For the lowest peak, pair it with
/// [`ProcessingRequest::streaming`]. The bytes are taken as STEP, exactly as
/// `process` takes them; an `.ifcZIP` goes through `unwrap_ifczip` first.
///
/// # Safety
///
/// The contract of [`MappedSource::open`], until this call returns.
pub unsafe fn process_path(
    path: impl AsRef<Path>,
    req: &ProcessingRequest,
    sink: &mut dyn ProcessingSink,
) -> io::Result<ProcessingResult> {
    // SAFETY: forwarded; the source is dropped before this returns.
    let source = unsafe { MappedSource::open(path) }?;
    Ok(process(&source, req, sink))
}

#[cfg(unix)]
mod unix {
    use std::fs::File;
    use std::os::fd::AsRawFd;
    use std::ptr::NonNull;

    /// An owned read-only mapping of `len > 0` bytes at `start`.
    pub(super) struct Mapping {
        start: NonNull<u8>,
        len: usize,
    }

    // SAFETY: the mapping is read-only and owned, and `munmap` may run on any
    // thread.
    unsafe impl Send for Mapping {}
    // SAFETY: shared access only ever reads.
    unsafe impl Sync for Mapping {}

    impl Mapping {
        /// Map the first `len` bytes of `file`. `None` for an empty file or
        /// one past the address space, and when the system refuses.
        ///
        /// # Safety
        /// `file` holds at least `len` bytes, from this call on, and stays
        /// unchanged while the mapping lives.
        pub(super) unsafe fn new(file: &File, len: u64) -> Option<Self> {
            // `slice::from_raw_parts` allows at most `isize::MAX` bytes.
            let len = usize::try_from(len).ok().filter(|&n| n > 0 && isize::try_from(n).is_ok())?;
            // SAFETY: a new mapping at an address the system picks touches no
            // existing memory. It outlives the descriptor.
            let start = unsafe {
                libc::mmap(std::ptr::null_mut(), len, libc::PROT_READ, libc::MAP_PRIVATE, file.as_raw_fd(), 0)
            };
            if start == libc::MAP_FAILED {
                return None;
            }
            let mapping = NonNull::new(start.cast()).map(|start| Self { start, len });
            if mapping.is_none() {
                // Address 0 is a legal mapping, but not a legal slice.
                // SAFETY: exactly the range just mapped, and nothing uses it.
                unsafe { libc::munmap(start, len) };
            }
            mapping
        }

        pub(super) fn bytes(&self) -> &[u8] {
            // SAFETY: `start..start + len` is mapped readable until `drop`, and
            // `new`'s contract keeps the bytes unchanged.
            unsafe { std::slice::from_raw_parts(self.start.as_ptr(), self.len) }
        }
    }

    impl Drop for Mapping {
        fn drop(&mut self) {
            // SAFETY: exactly the range `new` mapped, and no borrow is left.
            let rc = unsafe { libc::munmap(self.start.as_ptr().cast(), self.len) };
            debug_assert_eq!(rc, 0, "munmap of an owned mapping");
        }
    }
}
