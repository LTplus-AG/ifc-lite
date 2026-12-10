// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

#![cfg(not(target_arch = "wasm32"))]

//! Parity tests verifying that the native `>= 8 MiB` parallel entity scan
//! stitches every shard identically to the single-threaded serial scan and
//! preserves IFC2x3 `ePSet_MapConversion` georeferencing across both paths.

use ifc_lite_processing::{process, ProcessingRequest};
use std::fmt::Write as _;

fn build_large_ifc() -> Vec<u8> {
    let pad = " ".repeat(500);
    let mut s = String::with_capacity(9_500_000);
    s.push_str("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n");
    s.push_str("#1=IFCPROJECT('0',$,'P',$,$,$,$,$,$);\n");
    for i in 2u32..=17_000 {
        let _ = writeln!(s, "#{i}=IFCCARTESIANPOINT(({i}.0,0.0,0.0));{pad}");
    }
    // Placed past the 8 MiB mark so only later stitched shards observe them,
    // including an IFC2x3 `ePSet_MapConversion` georeferencing property set.
    s.push_str("#17001=IFCWALL('w1',$,'Wall1',$,$,$,#99999,$);\n");
    s.push_str("#17002=IFCWALL('w2',$,'Wall2',$,$,$,#99998,$);\n");
    s.push_str("#17003=IFCINDEXEDTRIANGLETEXTUREMAP((),$,#101,#102);\n");
    s.push_str("#17004=IFCPRESENTATIONLAYERASSIGNMENT('WallLayer',$,(#99999),$);\n");
    s.push_str("#17005=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1000.5),$);\n");
    s.push_str("#17006=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.25),$);\n");
    s.push_str("#17007=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(42.),$);\n");
    s.push_str("#17008=IFCPROPERTYSET('0PSet00000000000000001',$,'ePSet_MapConversion',$,(#17005,#17006,#17007));\n");
    s.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    assert!(s.len() >= 8 * 1024 * 1024, "fixture must trigger parallel scan (>= 8 MiB)");
    s.into_bytes()
}

#[test]
fn parallel_large_file_scan_matches_serial_entity_job_and_georef() {
    let content = build_large_ifc();
    let req = ProcessingRequest::default();

    let serial_pool = rayon::ThreadPoolBuilder::new()
        .num_threads(1)
        .build()
        .expect("1-thread rayon pool");
    let serial = serial_pool.install(|| process(&content, &req, &mut ()));

    let parallel_pool = rayon::ThreadPoolBuilder::new()
        .num_threads(4)
        .build()
        .expect("4-thread rayon pool");
    let parallel = parallel_pool.install(|| process(&content, &req, &mut ()));

    assert_eq!(parallel.metadata.entity_count, 17_008);
    assert_eq!(parallel.metadata.entity_count, serial.metadata.entity_count);
    assert_eq!(parallel.metadata.geometry_entity_count, 2);
    assert_eq!(
        parallel.metadata.geometry_entity_count,
        serial.metadata.geometry_entity_count
    );

    let serial_geo = serial
        .metadata
        .georeferencing
        .as_ref()
        .expect("serial scan preserves IFC2x3 ePSet_MapConversion");
    let par_geo = parallel
        .metadata
        .georeferencing
        .as_ref()
        .expect("parallel scan preserves IFC2x3 ePSet_MapConversion");
    assert!((serial_geo.eastings - 1000.5).abs() < 1e-6);
    assert!((par_geo.eastings - 1000.5).abs() < 1e-6);
    assert!((par_geo.northings - 2000.25).abs() < 1e-6);
    assert!((par_geo.orthogonal_height - 42.0).abs() < 1e-6);
}
