// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Finite local-source preparation pilot. No remote fetching or coverage claims.
pub mod elevation_catalog;
mod cli;
mod footprints;
mod durable;
mod index;
mod preparation;
mod reader;

pub use cli::run_local_pilot;

pub async fn run_cli(args: &[String]) -> anyhow::Result<bool> {
    if elevation_catalog::run_cli(args).await.map_err(anyhow::Error::msg)? { return Ok(true); }
    run_local_pilot(args)
}

pub fn routes_from_env<S: Clone + Send + Sync + 'static>() -> anyhow::Result<axum::Router<S>> {
    Ok(axum::Router::new())
}
