// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The independent evaluator payload exposes the definition slice and the evaluation of a file's
//! occurrences without linking the IFC engine.

#[path = "../src/ifcx_param_file.rs"]
mod ifcx_param_file;
#[path = "../src/ifcx_param_slice.rs"]
mod ifcx_param_slice;

/// Lets an evaluation that needs too much memory stop as `pending` before the module runs out.
#[global_allocator]
static ALLOCATOR: ifcx_param_file::CountingAllocator = ifcx_param_file::CountingAllocator;
