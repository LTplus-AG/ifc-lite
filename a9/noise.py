# adds throwaway tests that print numbers; never committed
p='rust/processing/src/data_model/refused_tests.rs'
s=open(p).read()+'''
#[test]
#[ignore]
fn zz_noise() {
    let list = std::fs::read_to_string(std::env::var("NOISE_LIST").unwrap()).unwrap();
    for file in list.lines() {
        let Ok(bytes) = std::fs::read(file) else { continue };
        let text = String::from_utf8_lossy(&bytes);
        let (_, warnings) = refusals_warned(|| extract_data_model(&text));
        let shown = warnings.join(" | ").replace('\\n', " ");
        let tail: String = shown.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
        println!("NOISE\\t{file}\\t{}\\t{tail}", bytes.len());
    }
}

#[test]
#[ignore]
fn zz_time() {
    let file = std::env::var("TIME_FILE").unwrap();
    let text = String::from_utf8_lossy(&std::fs::read(&file).unwrap()).into_owned();
    let mut times: Vec<f64> = (0..7).map(|_| {
        let start = std::time::Instant::now();
        std::hint::black_box(extract_data_model(&text));
        start.elapsed().as_secs_f64() * 1000.0
    }).collect();
    times.sort_by(f64::total_cmp);
    println!("TIME min {:.1} median {:.1} ms", times[0], times[3]);
}
'''
open(p,'w').write(s)
