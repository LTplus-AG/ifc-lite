// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Running a pass on a chosen number of threads.

use ifc_lite_processing::{geometry_pool_builder, process, ProcessingRequest, ProcessingResult};

/// The whole result for `text` on a pool of `threads` threads; 0 is one per
/// core, the default of every caller.
pub fn on_threads(threads: usize, text: &[u8]) -> ProcessingResult {
    let pool = geometry_pool_builder()
        .num_threads(threads)
        .build()
        .expect("a thread pool");
    pool.install(|| process(text, &ProcessingRequest::full_pass(), &mut ()))
}
