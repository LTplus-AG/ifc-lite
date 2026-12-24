#!/bin/bash
HERE=$(cd "$(dirname "$0")" && pwd)
bash $HERE/tests.sh; bash $HERE/measure.sh
