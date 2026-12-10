/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-platform OS process-tree memory sampler for Chrome (captures WASM
 * linear memory and SharedArrayBuffers that V8 Runtime.getHeapUsage omits).
 *
 * - On Linux (local Playwright Chromium or `--cdp-url`): matches root browser
 *   PIDs carrying `--user-data-dir=<profileDir>` or `--remote-debugging-port=<port>`,
 *   walks descendant PIDs via `/proc/<pid>/stat` PPID closure so zygote/renderer/
 *   gpu-process/utility children are included, and sums `/proc/<pid>/smaps_rollup`
 *   Private (`Private_Clean + Private_Dirty`), PSS, and RSS.
 * - On WSL or native Windows driving Chrome over CDP: runs one persistent
 *   PowerShell helper that tracks the Chrome/chrome-headless-shell tree matching
 *   `--remote-debugging-port=<port>` and streams `PrivateMemorySize64` /
 *   `WorkingSet64` totals every `intervalMs`.
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const WSL_PS = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
const WSL_NVIDIA_SMI = '/usr/lib/wsl/lib/nvidia-smi';

export function createHwVramTracker() {
  const baseByGpu = new Map();
  const curByGpu = new Map();
  let latest = null;
  return {
    ingestLine(line) {
      const parts = String(line).split(',').map((s) => s.trim());
      const gpuId = parts.length >= 2 ? parts[0] : '0';
      const mib = Number(parts.length >= 2 ? parts[1] : parts[0]);
      if (!Number.isFinite(mib) || mib < 0) return latest;
      const bytes = Math.round(mib * 1048576);
      if (!baseByGpu.has(gpuId)) baseByGpu.set(gpuId, bytes);
      curByGpu.set(gpuId, bytes);
      let usedBytes = 0;
      let baseBytes = 0;
      let deltaBytes = 0;
      for (const [id, cur] of curByGpu) {
        const base = baseByGpu.get(id) ?? cur;
        usedBytes += cur;
        baseBytes += base;
        deltaBytes += Math.max(0, cur - base);
      }
      latest = { usedBytes, deltaBytes, baseBytes };
      return latest;
    },
    clear() { latest = null; },
    latest: () => latest,
  };
}

function startHwVramSampler(intervalMs) {
  if (!existsSync(WSL_NVIDIA_SMI)) return { latest: () => null, stop: () => {} };
  const tracker = createHwVramTracker();
  const child = spawn(WSL_NVIDIA_SMI, [
    '--query-gpu=index,memory.used', '--format=csv,noheader,nounits',
    '-lms', String(Math.max(500, intervalMs)),
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  child.on('error', () => { tracker.clear(); /* swallow-ok: nvidia-smi optional */ });
  child.on('exit', () => tracker.clear());
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => tracker.ingestLine(line));
  rl.on('close', () => tracker.clear());
  return {
    latest: () => tracker.latest(),
    stop: () => {
      try { rl.close(); } catch { /* swallow-ok */ }
      try { child.kill('SIGKILL'); } catch { /* swallow-ok */ }
    },
  };
}

/** Walk `parentByPid` (pid -> ppid) starting from `roots` and return all PIDs in the process tree. */
export function collectDescendantPids(roots, parentByPid) {
  const tree = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of parentByPid) {
      if (!tree.has(pid) && tree.has(ppid)) {
        tree.add(pid);
        grew = true;
      }
    }
  }
  return [...tree];
}

function cmdlineHasArg(cmd, needle) {
  let idx = cmd.indexOf(needle);
  while (idx !== -1) {
    const prev = idx === 0 ? '\0' : cmd[idx - 1];
    const next = idx + needle.length < cmd.length ? cmd[idx + needle.length] : '\0';
    if ((prev === '\0' || /\s/.test(prev)) && (next === '\0' || /\s/.test(next))) return true;
    idx = cmd.indexOf(needle, idx + 1);
  }
  return false;
}

export function cmdlineMatchesChromeTarget(cmd, target) {
  if (!cmd) return false;
  if (typeof target === 'string') return cmdlineHasArg(cmd, `--user-data-dir=${target}`);
  if (target?.profileDir && cmdlineHasArg(cmd, `--user-data-dir=${target.profileDir}`)) return true;
  if (target?.cdpPort && cmdlineHasArg(cmd, `--remote-debugging-port=${target.cdpPort}`)) return true;
  return false;
}

/** Parse `/proc/<pid>/smaps_rollup` into true private bytes (`Private_Clean + Private_Dirty`), PSS, and RSS. */
export function parseSmapsRollupBytes(rollup) {
  const privateCleanKb = Number(/^Private_Clean:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
  const privateDirtyKb = Number(/^Private_Dirty:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
  const pssKb = Number(/^Pss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
  const rssKb = Number(/^Rss:\s+(\d+)/m.exec(rollup)?.[1] ?? 0);
  return {
    privateBytes: (privateCleanKb + privateDirtyKb) * 1024,
    pssBytes: pssKb * 1024,
    workingSetBytes: rssKb * 1024,
  };
}

export function listLinuxChromeTree(target) {
  const hasTarget = typeof target === 'string'
    ? target.length > 0
    : Boolean(target?.profileDir || target?.cdpPort);
  if (!hasTarget) return [];
  let entries;
  try {
    entries = readdirSync('/proc');
  } catch {
    // swallow-ok: /proc unavailable outside Linux
    return [];
  }
  const roots = [];
  const parentByPid = new Map();
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    try {
      const cmd = readFileSync(`/proc/${name}/cmdline`, 'utf8');
      const argv0 = cmd.split('\0', 1)[0] ?? '';
      if (/(?:chrome|chromium|headless[-_]shell)/i.test(argv0) && cmdlineMatchesChromeTarget(cmd, target)) roots.push(pid);
    } catch {
      // swallow-ok: transient /proc entry exited between readdir and read
    }
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const closeParen = stat.lastIndexOf(')');
      if (closeParen !== -1) {
        const fields = stat.slice(closeParen + 2).split(' ');
        const ppid = Number(fields[1]);
        if (Number.isInteger(ppid)) parentByPid.set(pid, ppid);
      }
    } catch {
      // swallow-ok: transient /proc entry exited between readdir and stat read
    }
  }
  return roots.length > 0 ? collectDescendantPids(roots, parentByPid) : [];
}

function readLinuxChromeMemory(target) {
  if (process.platform !== 'linux') return null;
  const pids = listLinuxChromeTree(target);
  if (!pids.length) return null;
  const byType = {};
  let totalPrivateBytes = 0;
  let totalPssBytes = 0;
  let totalRssBytes = 0;
  let readableCount = 0;
  for (const pid of pids) {
    let type = 'browser';
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      type = /--type=([\w-]+)/.exec(cmd)?.[1] ?? 'browser';
    } catch {
      // swallow-ok: process exited mid-sample
      continue;
    }
    let rollup;
    try {
      rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
    } catch {
      // swallow-ok: process exited or kernel denied smaps_rollup
      continue;
    }
    const { privateBytes, pssBytes, workingSetBytes } = parseSmapsRollupBytes(rollup);
    byType[type] = (byType[type] ?? 0) + privateBytes;
    totalPrivateBytes += privateBytes;
    totalPssBytes += pssBytes;
    totalRssBytes += workingSetBytes;
    readableCount++;
  }
  if (readableCount === 0) return null;
  return {
    kind: 'linux-proc',
    privateBytes: totalPrivateBytes,
    pssBytes: totalPssBytes,
    workingSetBytes: totalRssBytes,
    procCount: readableCount,
    byType,
  };
}

function parseCdpPort(cdpHttpUrl) {
  if (!cdpHttpUrl) return null;
  try {
    const parsed = new URL(cdpHttpUrl);
    return parsed.port && /^\d+$/.test(parsed.port) ? parsed.port : null;
  } catch {
    // swallow-ok: invalid URL disables Windows CDP process lookup cleanly
    return null;
  }
}

/**
 * Start tracking OS memory of the Chrome instance.
 * Returns `{ latest(), sampleNow(), stop() }` where `latest()` never blocks ticks.
 */
export function startOsMemoryMonitor({ profileDir = null, cdpHttpUrl = null, intervalMs = 250, windowsHost = false }) {
  const safeIntervalMs = Number.isFinite(intervalMs) ? Math.max(100, Math.round(intervalMs)) : 500;
  const cdpPort = parseCdpPort(cdpHttpUrl);
  const psExe = process.platform === 'win32' ? 'powershell.exe' : (existsSync(WSL_PS) ? WSL_PS : null);
  const hwVram = startHwVramSampler(safeIntervalMs);
  const withVram = (sample) => {
    const vram = hwVram.latest();
    if (!sample) return vram ? { kind: 'vram-only', privateBytes: null, pssBytes: null, workingSetBytes: null, procCount: null, hwVramUsedBytes: vram.usedBytes, hwVramDeltaBytes: vram.deltaBytes } : null;
    return { ...sample, hwVramUsedBytes: vram?.usedBytes ?? null, hwVramDeltaBytes: vram?.deltaBytes ?? null };
  };

  if (process.platform === 'linux' && !windowsHost) {
    const linuxTarget = profileDir ? { profileDir } : (cdpPort ? { cdpPort } : null);
    if (linuxTarget) {
      const initial = readLinuxChromeMemory(linuxTarget);
      // Use Linux /proc whenever profileDir was passed, on native Linux (no PowerShell), or if a local Linux Chrome matches cdpPort.
      if (profileDir || !psExe || initial !== null) {
        let latest = initial;
        // A Chrome that exited reads null, never its last sample: a crash must not look like a plateau.
        const timer = setInterval(() => { latest = readLinuxChromeMemory(linuxTarget); }, safeIntervalMs);
        return {
          latest: () => withVram(latest),
          // Background timer already tracks /proc on `safeIntervalMs`; avoid double-scanning on every CDP tick.
          sampleNow: () => withVram(latest),
          stop: () => { clearInterval(timer); hwVram.stop(); },
        };
      }
    }
  }

  if (!cdpPort || !psExe) {
    return { latest: () => withVram(null), sampleNow: () => withVram(null), stop: () => { hwVram.stop(); } };
  }
  const spawnCwd = process.platform === 'win32' ? undefined : '/mnt/c';

  const psScript = `
$ErrorActionPreference = 'SilentlyContinue'
$portRegex = '--remote-debugging-port=${cdpPort}(?:\\s|"|$)'
$procFilter = "Name='chrome.exe' OR Name='chrome-headless-shell.exe'"
$rootPid = 0
for ($i = 0; $i -lt 20 -and $rootPid -eq 0; $i++) {
  $p = Get-CimInstance Win32_Process -Filter $procFilter | Where-Object { $_.CommandLine -match $portRegex -and $_.CommandLine -notmatch '--type=' } | Select-Object -First 1
  if ($p) { $rootPid = [int]$p.ProcessId } else { Start-Sleep -Milliseconds 100 }
}
if ($rootPid -eq 0) { exit 0 }
$pids = @($rootPid)
$roles = @{ $rootPid = 'browser' }
$tick = 0
while ($true) {
  if (($tick % 4) -eq 0) {
    $all = Get-CimInstance Win32_Process -Filter $procFilter | Select-Object ProcessId, ParentProcessId, CommandLine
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
    $roles = @{}
    foreach ($row in $all) {
      $pidInt = [int]$row.ProcessId
      if (-not $set.Contains($pidInt)) { continue }
      $cmd = [string]$row.CommandLine
      $role = 'browser'
      if ($cmd -match '--type=([a-z-]+)') {
        $role = $Matches[1]
        if ($role -eq 'utility' -and $cmd -match '--utility-sub-type=([A-Za-z0-9_.]+)') {
          $sub = $Matches[1]
          if ($sub -match 'Storage') { $role = 'storage' }
          elseif ($sub -match 'Network') { $role = 'network' }
          else { $role = 'utility' }
        }
      }
      $roles[$pidInt] = $role
    }
  }
  $priv = [int64]0; $ws = [int64]0; $wsPriv = [int64]0; $alive = 0
  $pidSet = New-Object 'System.Collections.Generic.HashSet[int]'
  foreach ($id in $pids) { [void]$pidSet.Add([int]$id) }
  $roleWsPriv = @{}
  $perfRows = Get-CimInstance Win32_PerfRawData_PerfProc_Process -Filter "Name LIKE 'chrome%'" | Select-Object IDProcess, WorkingSetPrivate
  foreach ($pr in $perfRows) {
    $pidInt = [int]$pr.IDProcess
    if ($pidSet.Contains($pidInt)) {
      $v = [int64]$pr.WorkingSetPrivate
      $wsPriv += $v
      $rName = if ($roles.ContainsKey($pidInt)) { $roles[$pidInt] } else { 'other' }
      $roleWsPriv[$rName] = ([int64]$roleWsPriv[$rName]) + $v
    }
  }
  foreach ($id in $pids) {
    $proc = $null
    try {
      $proc = [System.Diagnostics.Process]::GetProcessById($id)
      $priv += $proc.PrivateMemorySize64
      $ws += $proc.WorkingSet64
      $alive++
    } catch {
      # Process exited between PID tree refreshes.
    } finally {
      if ($proc) { $proc.Dispose() }
    }
  }
  if ($alive -eq 0) { break }
  $roleParts = @()
  foreach ($k in $roleWsPriv.Keys) { $roleParts += ($k + '=' + [math]::Round($roleWsPriv[$k] / 1048576, 1)) }
  $roleStr = if ($roleParts.Count -gt 0) { $roleParts -join ',' } else { '-' }
  Write-Output ("$priv $ws $alive $wsPriv $roleStr")
  [Console]::Out.Flush()
  $tick++
  Start-Sleep -Milliseconds ${safeIntervalMs}
}
`;

  let latest = null;
  const encodedScript = Buffer.from(psScript, 'utf16le').toString('base64');
  const child = spawn(psExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedScript], {
    ...(spawnCwd ? { cwd: spawnCwd } : {}),
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  child.on('error', (err) => {
    console.warn('[os-process-memory] PowerShell monitor failed to spawn:', err.message);
  });
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3) return;
    const priv = Number(parts[0]);
    const ws = Number(parts[1]);
    const procCount = Number(parts[2]);
    const wsPriv = parts.length >= 4 ? Number(parts[3]) : 0;
    const byRole = {};
    if (parts.length >= 5 && parts[4] !== '-') {
      for (const kv of parts[4].split(',')) {
        const [k, v] = kv.split('=');
        const num = Number(v);
        if (k && Number.isFinite(num)) byRole[k] = num;
      }
    }
    const vram = hwVram.latest();
    if (Number.isFinite(priv) && Number.isFinite(ws)) {
      latest = {
        kind: 'win-chrome',
        privateBytes: priv,
        pssBytes: null,
        privateWorkingSetBytes: Number.isFinite(wsPriv) && wsPriv > 0 ? wsPriv : null,
        workingSetBytes: ws,
        procCount,
        byRole: Object.keys(byRole).length > 0 ? byRole : null,
        hwVramUsedBytes: vram?.usedBytes ?? null,
        hwVramDeltaBytes: vram?.deltaBytes ?? null,
      };
    }
  });

  return {
    latest: () => withVram(latest),
    sampleNow: () => withVram(latest),
    stop: () => {
      hwVram.stop();
      try { rl.close(); } catch { /* swallow-ok: readline may already be closed */ }
      try { child.kill('SIGKILL'); } catch { /* swallow-ok: PowerShell child may already have exited */ }
    },
  };
}
