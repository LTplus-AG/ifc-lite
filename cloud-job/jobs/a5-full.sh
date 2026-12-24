# a5-full.sh <script>: runs the script and keeps its whole output in ~/job/extra-01.txt, extra-02.txt, ... (the run log cuts long messages).
D=$(cd "$(dirname "$0")" && pwd)
bash "$D/$1" 2>&1 | tee ~/job/full.log; rc=${PIPESTATUS[0]}
split -b 1700 -d -a 2 --additional-suffix=.txt ~/job/full.log ~/job/extra-
exit $rc
