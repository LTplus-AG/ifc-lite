/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-platform OS process-tree memory sampler for Chrome (captures WASM
 * linear memory and SharedArrayBuffers that V8 Runtime.getHeapUsage omits).
 *
 * - On Linux (local Playwright Chromium): sums `/proc/<pid>/smaps_rollup` PSS.
 * - On WSL driving Windows Chrome over CDP (`IFC_GPU_CDP_URL`): runs one
 *   persistent PowerShell helper that tracks the Chrome process tree matching
 *   `--remote-debugging-port=<port>` and streams `PrivateMemorySize64` /
 *   `WorkingSet64` totals every `intervalMs`.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { chromeTree } from './huge-geometry-browser.mjs';

const WIN_PS = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';

function readLinuxPss(profileDir) {
  if (!profileDir || process.platform !== 'linux') return null;
  const pids = chromeTree(profileDir);
  if (!pids.length) return null;
  const byType = {};
  let totalBytes = 0;
  for (const pid of pids) {
    let type = 'browser';
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      type = /--type=([\w-]+)/.exec(cmd)?.[1] ?? 'browser';
    } catch { continue; }
    let kb = 0;
    try {
      kb = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    } catch { continue; }
    const bytes = kb * 1024;
    byType[type] = (byType[type] ?? 0) + bytes;
    totalBytes += bytes;
  }
  return { kind: 'linux-pss', totalBytes, workingSetBytes: totalBytes, procCount: pids.length, byType };
}

/**
 * Start tracking OS memory of the Chrome instance.
 * Returns `{ latest(), stop() }` where `latest()` is synchronous and never blocks ticks.
 */
export function startOsMemoryMonitor({ profileDir = null, cdpHttpUrl = null, intervalMs = 250 }) {
  if (profileDir && process.platform === 'linux') {
    let latest = readLinuxPss(profileDir);
    const timer = setInterval(() => { latest = readLinuxPss(profileDir) ?? latest; }, intervalMs);
    return {
      latest: () => latest,
      sampleNow: () => { latest = readLinuxPss(profileDir) ?? latest; return latest; },
      stop: () => { clearInterval(timer); },
    };
  }

  const portMatch = cdpHttpUrl && /:(\d+)/.exec(cdpHttpUrl);
  if (!portMatch || !existsSync(WIN_PS)) {
    return { latest: () => null, sampleNow: () => null, stop: () => {} };
  }
  const cdpPort = portMatch[1];
  // Discover the root Chrome PID holding `--remote-debugging-port=<cdpPort>` and all its children.
  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$portFlag = '*--remote-debugging-port=${cdpPort}*'
$rootPid = 0
for ($i = 0; $i -lt 20 -and $rootPid -eq 0; $i++) {
  $p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like $portFlag } | Select-Object -First 1
  if ($p) { $rootPid = [int]$p.ProcessId } else { Start-Sleep -Milliseconds 100 }
}
if ($rootPid -eq 0) { exit 0 }
$pids = @($rootPid)
$tick = 0
while ($true) {
  if (($tick % 4) -eq 0) {
    $all = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Select-Object ProcessId, ParentProcessId
    $set = New-Object 'System.Collections.Generic.HashSet[int]'
    [void]$set.Add($rootPid)
    $grew = $true
    while ($grew) {
      $grew = $false
      foreach ($row in $all) {
        if ($set.Contains([int]$row.ParentProcessId) -and -not $set.Contains([int]$row.ProcessId)) {
          [void]$set.Add([int]$row.ProcessId); $grew = $true
        }
      }
    }
    $pids = @($set)
  }
  $priv = [int64]0; $ws = [int64]0; $alive = 0
  foreach ($id in $pids) {
    $proc = [System.Diagnostics.Process]::GetProcessById($id)
    if ($proc) { $priv += $proc.PrivateMemorySize64; $ws += $proc.WorkingSet64; $alive++ }
  }
  if ($alive -eq 0) { break }
  Write-Output ("$priv $ws $alive")
  [Console]::Out.Flush()
  $tick++
  Start-Sleep -Milliseconds ${Math.max(100, intervalMs)}
}
`;

  let latest = null;
  const child = spawn(WIN_PS, ['-NoProfile', '-NonInteractive', '-Command', psScript], {
    cwd: '/mnt/c',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) return;
    const priv = Number(parts[0]);
    const ws = Number(parts[1]);
    const procCount = Number(parts[2]);
    if (Number.isFinite(priv) && Number.isFinite(ws)) {
      latest = { kind: 'win-chrome', totalBytes: priv, workingSetBytes: ws, procCount };
    }
  });

  return {
    latest: () => latest,
    sampleNow: () => latest,
    stop: () => {
      try { rl.close(); } catch { /* ignore */ }
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    },
  };
}
