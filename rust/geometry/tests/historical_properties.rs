// SPDX-License-Identifier: MPL-2.0
//! Bounded, deterministic properties for historical STEP and geometry defects.
//! Set IFC_PROPERTIES_DEEP=1 to run 2,048 cases per property instead of 48.

#[path = "historical_properties/attributes.rs"]
mod attributes;
#[path = "historical_properties/cache_and_units.rs"]
mod cache_and_units;
#[path = "historical_properties/clipping.rs"]
mod clipping;
#[path = "historical_properties/common.rs"]
mod common;
#[path = "historical_properties/crs.rs"]
mod crs;
#[path = "historical_properties/mapped.rs"]
mod mapped;
#[path = "historical_properties/placement.rs"]
mod placement;
#[path = "historical_properties/schema.rs"]
mod schema;
#[path = "historical_properties/solid.rs"]
mod solid;
#[path = "historical_properties/strings.rs"]
mod strings;
#[path = "historical_properties/surfaces.rs"]
mod surfaces;
#[path = "historical_properties/tokens.rs"]
mod tokens;
#[path = "historical_properties/units.rs"]
mod units;
#[path = "historical_properties/voids.rs"]
mod voids;

use common::{config, step_file};
