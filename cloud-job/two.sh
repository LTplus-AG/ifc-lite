#!/bin/bash
# two.sh <job> <commit> <main commit>: the job's own tests, then the checks merged with main, on one machine.
# Results of the first in ~/first/job, of the second in ~/job; ~/job/done appears when both are finished.
D=$(cd "$(dirname "$0")" && pwd); mkdir -p "$HOME/first"
HOME=$HOME/first bash "$D/cloud-run.sh" "$1" "$2"
rm -rf "$HOME/first/job/repo" "$HOME/first/job/tmp" "$HOME/first/job/tools"; git worktree prune
bash "$D/cloud-run.sh" "$1-checks" "$2" checks "$3"
