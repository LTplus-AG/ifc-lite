#!/bin/bash
# The result of m8x in under 1,900 characters: name, exit code, test counts. A name with "without-" must not be 0.
# "short.sh names" gives the names of the tests that failed and the whole difference of the exports.
cd ~/job || exit 1
short() { sed -E 's/^RESULT +//; s/ exit=/ /; s/ \(must not be 0\)//; s/Test Files [^T]*Tests/T/; s/ \([0-9]+\)//g; s/test result: ([a-zA-Z]+)\. ([0-9]+) passed; ([0-9]+) failed; ([0-9]+) ignored[^;]*;[^;]*;[^;]*;?( finished in [0-9.]+s)?/\2p\3f\4i/g; s/ passed/p/g; s/ failed/f/g; s/ skipped/s/g; s/c6_data_model_synthetic/c6/g; s/fell: +([^:]+: )(FAIL|×) +/fell: \1/; s/. (tests|pass|fail|skipped) ([0-9]+)/ \1 \2/g'; }
grep -a '^RESULT' cmd.txt > r.txt
if [ "${1:-}" = names ]; then grep -a 'fell:' r.txt | short | cut -c1-150 | awk -F: '!s[$2]++' | head -c 1900; exit; fi
if [ "${1:-}" = lines ]; then grep -aE 'diff |files compared' r.txt | short | cut -c1-170 | head -c 1900; exit; fi
{ grep -aE '^(HEAD|STOP|COMMAND|SETUP .* rc=[1-9])' clean.txt | cut -c1-90 | awk '!s[$0]++'
  grep -avE 'fell:|diff |bytes [0-9]|MOVED' r.txt | short | cut -c1-125; grep -a MOVED r.txt | short | cut -c1-110; grep -a 'diff ' r.txt | short | cut -c1-100
} | head -c 1900
