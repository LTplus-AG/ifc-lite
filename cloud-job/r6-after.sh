until [ -f ~/job/done ]; do sleep 5; done
export PATH=$HOME/job/tools/node_modules/.bin:$PATH
cd ~/job/repo/apps/viewer && node --import tsx --import ./src/test/vite-module-hooks.mjs --test --test-concurrency=2 --test-timeout=180000 --test-reporter=tap src/hooks/ingest/unboundedIfcLoad.test.ts src/lib/unbounded/opfs-storage-worker.test.ts src/lib/unbounded/unbounded-storage.test.ts > ~/touched.log 2>&1
echo "TOUCHED exit=$? $(grep -aE '^# (tests|pass|fail|cancelled|skipped) ' ~/touched.log | tr '\n' ' ')" > ~/touched.txt
grep -aE -A14 '^ *not ok ' ~/touched.log | cut -c1-240 | head -c 1700 >> ~/touched.txt
{ cat ~/touched.txt; } | head -c 700 >> ~/job/summary.txt; touch ~/all-done
