// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The GLB file, read by the rules of glTF 2.0 alone and compared with the
//! meshes that went in, product by product. How a file is arranged is not
//! looked at: a shape may be written once for many products or once for each,
//! products may be split or put together. So this holds for every writer.

mod cases;
mod compare;
mod copies;
mod data;
mod models;
mod sameness;
mod scene;
mod surface;
mod surfaces;
mod work;

use ifc_lite_testkit::allocations::CountingAllocator;

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;
