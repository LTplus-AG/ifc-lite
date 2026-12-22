// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finite offline planning: corridor-plan landxml|ifc FILE AXIS_INDEX_OR_ID REQUEST.json
//! Request explicitly supplies qualified frame and source-distance partitions.
use ifc_lite_context::corridor::{adapters::{IfcCorridorAxis, LandXmlCorridorAxis}, plan_corridor, CorridorAxis, CorridorRequest};
use std::{fs, io::Read, path::Path};

fn read_bounded(path: &Path, limit: u64) -> Result<Vec<u8>, Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit { return Err("input file byte budget exceeded".into()); }
    Ok(bytes)
}
fn run(axis: &impl CorridorAxis, request: &CorridorRequest) -> Result<(), Box<dyn std::error::Error>> {
    let plan = plan_corridor(axis, request, || false)?;
    println!("{}", serde_json::to_string_pretty(&plan)?);
    if plan.stop != ifc_lite_context::corridor::CorridorStop::Complete { return Err("corridor planning incomplete; inspect omitted range".into()); }
    Ok(())
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args().collect();
    if args.len() != 5 { return Err("usage: corridor-plan landxml|ifc FILE AXIS_INDEX_OR_ID REQUEST.json".into()); }
    let bytes = read_bounded(Path::new(&args[2]), 32 * 1024 * 1024)?;
    let request: CorridorRequest = serde_json::from_slice(&read_bounded(Path::new(&args[4]), 1024 * 1024)?)?;
    match args[1].as_str() {
        "landxml" => {
            let document = ifc_lite_landxml::alignment::parse_landxml_alignments(&bytes)?;
            let alignment = document.alignments.get(args[3].parse::<usize>()?).ok_or("alignment index missing")?;
            run(&LandXmlCorridorAxis::new(alignment, document.units.as_ref())?, &request)
        }
        "ifc" => run(&IfcCorridorAxis(ifc_lite_geometry::AlignmentAxis::from_content(&bytes, args[3].parse()?)?), &request),
        _ => Err("unsupported format".into()),
    }
}
