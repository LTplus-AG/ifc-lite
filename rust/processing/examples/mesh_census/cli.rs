// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `mesh_census` command line.

use ifc_lite_processing::ProcessingRequest;
use std::collections::HashSet;
use std::sync::Arc;

/// A parsed command line: what to mesh and which models to read.
pub(super) struct Cli {
    pub(super) no_voids: bool,
    pub(super) ids: Option<HashSet<u32>>,
    pub(super) models: Vec<String>,
}

impl Cli {
    pub(super) fn request(&self) -> ProcessingRequest {
        ProcessingRequest::full_pass()
            .skip_voids(self.no_voids)
            .ids(self.ids.clone().map(Arc::new))
    }
}

/// Parse the arguments after the program name. Every `-`-prefixed argument
/// is a flag, so a misspelt one is an error rather than a model path.
pub(super) fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Cli, String> {
    let mut cli = Cli { no_voids: false, ids: None, models: Vec::new() };
    let mut args = args.into_iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--no-voids" => cli.no_voids = true,
            "--ids" => {
                let list = args.next().ok_or("--ids needs a comma-separated list of express ids")?;
                let ids = list
                    .split(',')
                    .map(|id| id.trim().parse().map_err(|_| format!("--ids: {id:?} is not an express id")))
                    .collect::<Result<HashSet<u32>, String>>()?;
                cli.ids = Some(ids);
            }
            flag if flag.starts_with('-') => return Err(format!("unknown flag {flag:?}")),
            model => cli.models.push(model.to_string()),
        }
    }
    if cli.models.is_empty() {
        return Err("pass at least one model".into());
    }
    Ok(cli)
}
