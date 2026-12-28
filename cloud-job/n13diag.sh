#!/bin/bash
# #14671 R4 read-only diagnostics: full alt-triangulator census and join-test output, plus a throwaway test-side edge print.
H=2d3093fcc0da91d8218afecdd6fae61dad12b132
W=$HOME/n13d; mkdir -p $W/out; cd "$(git rev-parse --show-toplevel)"
git cat-file -e "$H^{commit}" 2>/dev/null || git fetch -q origin "$H"
git worktree add -q --detach $W/repo $H && cd $W/repo || { echo STOP checkout; exit 1; }
export CARGO_TERM_COLOR=never IFC_LITE_REQUIRE_FIXTURES=1 CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_PROFILE_DEV_OPT_LEVEL=1 CARGO_PROFILE_TEST_OPT_LEVEL=1 CARGO_INCREMENTAL=0
unset IFCLITE_CENSUS_BLESS IFC_LITE_PRISM_CUT
node scripts/fixtures/fetch-fixtures.mjs >$W/f.log 2>&1; a=$?; node scripts/fixtures/fetch-fixtures.mjs --check >>$W/f.log 2>&1; echo "HEAD ${H:0:12} fixtures rc=$a check=$?"
G="cargo test -p ifc-lite-geometry"; A="--features triangulation-alt"
t() { local n=$1; shift; "$@" >$W/$n.log 2>&1; echo "$n rc=$? $(grep -a '^test result' $W/$n.log | awk '{p+=$4; f+=$6} END{print "passed="p" failed="f}')"
  sed -e "s|$W/repo|.|g" -e "s|$HOME|~|g" $W/$n.log | grep -avE '^ *(Compiling|Downloading|Downloaded|Locking|Updating|Adding) ' > $W/out/$n.txt; }
t alt-join $G $A --test issue_14671_composite_join -- --nocapture --test-threads=1
t alt-census $G $A --test triangulation_invariance watertightness_census_and_triangulator_invariance -- --exact --nocapture
python3 -I - rust/geometry/tests/issue_14671_composite_join.rs <<'P'
import sys
p=sys.argv[1]; s=open(p).read()
m='assert!(!ledger.is_empty() && ledger.strictly_paired(),\n                    "#92642'
assert s.count(m)==1
d='''if matches!(key, VertexKey::GridMul(_)) && !ledger.strictly_paired() {
                    let k = |i: u32| { let p = i as usize * 3; [0, 1, 2].map(|a| (f64::from(mesh.positions[p + a]) * 1e4).round() as i64) };
                    let mut uses = std::collections::BTreeMap::new();
                    for (t, tri) in mesh.indices.chunks_exact(3).enumerate() {
                        let q = [k(tri[0]), k(tri[1]), k(tri[2])];
                        if q[0] == q[1] || q[1] == q[2] || q[2] == q[0] { continue; }
                        for e in 0..3 {
                            let (a, b) = (q[e], q[(e + 1) % 3]);
                            let v = uses.entry(if a < b { (a, b) } else { (b, a) }).or_insert((0, 0, Vec::new()));
                            if a < b { v.0 += 1 } else { v.1 += 1 }
                            v.2.push(t);
                        }
                    }
                    eprintln!("DIAG alt={alt} local={local} cut={cut} origin={:?} rtc_applied={} triangles={}", mesh.origin, mesh.rtc_applied, mesh.triangle_count());
                    for (e, (f, r, ts)) in &uses {
                        if (*f, *r) == (1, 1) { continue; }
                        eprintln!("DIAG edge {e:?} forward={f} reverse={r}");
                        for &t in ts {
                            let tri = &mesh.indices[3 * t..3 * t + 3];
                            let v: Vec<_> = tri.iter().map(|&i| { let p = i as usize * 3; &mesh.positions[p..p + 3] }).collect();
                            eprintln!("DIAG   tri {t} idx={tri:?} v={v:?}");
                        }
                    }
                }
                '''
open(p,'w').write(s.replace(m,d+m))
P
echo "patched rc=$? files=$(git status --porcelain | wc -l)"
O="office_92642_stays_closed_through_the_opening -- --nocapture --test-threads=1"
t diag-default $G --test issue_14671_composite_join $O
t diag-alt $G $A --test issue_14671_composite_join $O
git diff > $W/out/diag-print.patch; git checkout -q -- .
grep -a -h 'panicked at' -A1 $W/out/alt-*.txt | grep -a '^#' | cut -c1-180 | head -4
grep -a -h -E '^ +(REGRESSED|COVERAGE|IMPROVED|VOLUME|RETESS|ADDED|RECLASS)' $W/out/alt-census.txt | cut -c1-200 | head -5
for n in diag-default diag-alt; do echo "== $n"; grep -a '^DIAG' $W/out/$n.txt | grep -av ' tri ' | head -4 | cut -c1-160; done
leak=$(grep -rlaE '/Users/|/home/|/root/|\.t3/|ghp_|sk-ant|BEGIN .*PRIVATE' $W/out | wc -l); kib=$(du -sk $W/out | cut -f1)
echo "scan leak=$leak kib=$kib"
if [ $leak = 0 ] && [ $kib -lt 5000 ]; then
  export GIT_INDEX_FILE=$W/idx
  for f in $W/out/*; do git update-index --add --cacheinfo "100644,$(git hash-object -w --no-filters "$f"),$(basename "$f")"; done
  export GIT_AUTHOR_NAME='Louis Trümpler' GIT_AUTHOR_EMAIL=78563314+louistrue@users.noreply.github.com; export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  c=$(git commit-tree $(git write-tree) -m "chore: temporary diagnostic data")
  git push -q origin "$c:refs/heads/cloud/n13diag-out-2d3093fc" >$W/push.log 2>&1; echo "push rc=$? commit=$c"
fi
