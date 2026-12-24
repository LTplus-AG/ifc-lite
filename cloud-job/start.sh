# start.sh <cloud-run.sh args>: unpack the runner and start it in the background; poll with: bash ~/w.sh
rm -rf ~/runner; mkdir -p ~/runner; git archive FETCH_HEAD cloud-job | tar -x -C ~/runner
cat > ~/w.sh <<'W'
timeout 560 bash -c 'until [ -f ~/job/done ]; do sleep 5; if ! pgrep -f cloud-job/cloud-run.sh >/dev/null; then sleep 3; break; fi; done'
tail -2 ~/job/progress 2>/dev/null; grep -a ^RESULT ~/job/report.txt 2>/dev/null | cut -c1-200
if [ -f ~/job/done ]; then echo FINISHED; elif pgrep -f cloud-job/cloud-run.sh >/dev/null; then echo RUNNING; else echo STOPPED; tail -30 ~/run.log; fi
W
nohup bash ~/runner/cloud-job/cloud-run.sh "$@" > ~/run.log 2>&1 &
echo started
