// SPDX-License-Identifier: MPL-2.0
//! Tests for IFC2X3 schedule and order legacy loss warnings.
//! TypeScript twin: `packages/export/src/schema-converter-schedule-times.test.ts`.

fn named_losses(model: &str, to: &str) -> [(&'static str, Vec<String>); 3] {
    let options = crate::StepOptions { schema: Some(to.to_owned()), ..Default::default() };
    let (_, _, direct) = crate::export_step_with_diagnostics(model.as_bytes(), &options).unwrap();
    let (_, logged) = crate::export_step_with_log(model.as_bytes(), &options, &crate::MutationLog::default()).unwrap();
    let (_, merged) = crate::export_merged_with_stats(&[model.as_bytes()], &crate::MergedOptions { schema: options.schema, ..Default::default() });
    let keep = |w: Vec<String>| w.into_iter().filter(|s| s.contains("missing from the exported file")).collect();
    [("direct", keep(direct)), ("logged", keep(logged.warnings)), ("merged", keep(merged.warnings))]
}

fn wrap(data: &str) -> String {
    format!(
        "ISO-10303-21;HEADER;FILE_SCHEMA(('IFC2X3'));ENDSEC;DATA;\n\
         #1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);\n\
         #10=IFCCALENDARDATE(8,1,2024);\n\
         #11=IFCLOCALTIME(8,0,0.,$,$);\n\
         #12=IFCDATEANDTIME(#10,#11);\n\
         #40=IFCBUILDING('0GUID00000000000000040',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);\n\
         #41=IFCREGULARTIMESERIES('S',$,#12,#12,.CONTINUOUS.,.MEASURED.,$,$,1.,(#42));\n\
         #42=IFCTIMESERIESVALUE((IFCREAL(1.)));\n\
         #43=IFCRELASSIGNSTOPROJECTORDER('0GUID00000000000000043',$,$,$,(#40),$,#44);\n\
         #44=IFCPROJECTORDER('0GUID00000000000000044',$,'Order',$,$,'ID',.WORKORDER.,$);\n\
         {data}\nENDSEC;END-ISO-10303-21;"
    )
}

#[test]
fn an_upgrade_names_what_schedule_and_order_records_lose() {
    let model = wrap(
        "#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,#12,$,$,$,#12,345600.,$,$,$,$,.F.,$,$,$,0.5);\n\
         #28=IFCSCHEDULETIMECONTROL('0GUID00000000000000028',$,$,$,$,$,$,$,#12,$,$,$,#12,345600.,$,$,$,$,.F.,$,$,$,$);\n\
         #30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,#40,#40,('Lamp'));\n\
         #31=IFCORDERACTION('0GUID00000000000000031',$,'Order',$,$,'T3',$,$,.F.,$,'A1');\n\
         #32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,(#12),.ANNUAL.,#41);\n\
         #33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,(#43),.WORK.);",
    );
    let losses = [
        "2 IfcScheduleTimeControl record(s) were not converted: the dates, durations, criticality and progress of their tasks are missing from the exported file.",
        "1 IfcMove record(s) were written as IfcTask: the places they move from and to and their punch lists are missing from the exported file.",
        "1 IfcOrderAction record(s) were written as IfcTask: their action IDs are missing from the exported file.",
        "1 IfcTimeSeriesSchedule record(s) were not converted: their dates, their type and the link to their time series are missing from the exported file.",
        "1 IfcProjectOrderRecord record(s) were not converted: their type and the list of their orders are missing from the exported file.",
    ];
    for (to, expected) in [("IFC4", &losses[..]), ("IFC4X3", &losses[..]), ("IFC2X3", &[]), ("IFC5", &[])] {
        for (writer, warnings) in named_losses(&model, to) {
            assert_eq!(warnings, expected, "{writer} {to}");
        }
    }
}

#[test]
fn unset_legacy_slots_emit_no_false_loss_warnings() {
    let model = wrap(
        "#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);\n\
         #30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,$,$,$);\n\
         #31=IFCORDERACTION('0GUID00000000000000031',$,'Order',$,$,'T3',$,$,.F.,$,$);\n\
         #32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,$,$,$);\n\
         #33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,$,$);",
    );
    for to in ["IFC4", "IFC4X3"] {
        for (writer, warnings) in named_losses(&model, to) {
            assert!(warnings.is_empty(), "{writer} {to}: {warnings:?}");
        }
    }
}

#[test]
fn partly_populated_legacy_records_name_only_populated_fields() {
    let model = wrap(
        "#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,.T.,$,$,$,$);\n\
         #28=IFCSCHEDULETIMECONTROL('0GUID00000000000000028',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);\n\
         #30=IFCMOVE('0GUID00000000000000030',$,'Move',$,$,'T2',$,$,.F.,$,#40,#40,$);\n\
         #32=IFCTIMESERIESSCHEDULE('0GUID00000000000000032',$,'Series',$,$,$,.ANNUAL.,#41);\n\
         #33=IFCPROJECTORDERRECORD('0GUID00000000000000033',$,'Record',$,$,(#43),$);",
    );
    let expected = [
        "1 IfcScheduleTimeControl record(s) were not converted: the criticality of their tasks is missing from the exported file.",
        "1 IfcMove record(s) were written as IfcTask: the places they move from and to are missing from the exported file.",
        "1 IfcTimeSeriesSchedule record(s) were not converted: their type and the link to their time series are missing from the exported file.",
        "1 IfcProjectOrderRecord record(s) were not converted: the list of their orders is missing from the exported file.",
    ];
    for to in ["IFC4", "IFC4X3"] {
        for (writer, warnings) in named_losses(&model, to) {
            assert_eq!(warnings, expected, "{writer} {to}");
        }
    }
}
