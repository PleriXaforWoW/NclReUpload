'use strict';
// V1.0.12 内存优化模块
// 1) 释放进程工作集（PCL 式 EmptyWorkingSet）：把各进程长期不用的内存页归还系统，
//    效果约等于降低 1/3 物理内存占用；机械硬盘上可能短暂卡顿。
// 2) 白名单进程清理：只针对明确的“可安全结束”的后台进程；绝不碰系统关键进程、
//    启动器自身与正在运行的游戏进程。所有清理都必须由用户在界面上勾选确认，
//    本模块不会自动杀任何进程。
// 只在 Windows 上做真实系统操作；其他平台优雅降级，保证不报错、不崩溃。

const os = require('os');
const { execFile } = require('child_process');

// 系统关键进程：无论如何都不会被列入可清理清单。
const CRITICAL = new Set([
  'system', 'system idle process', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe',
  'winlogon.exe', 'services.exe', 'lsass.exe', 'lsass', 'svchost.exe', 'svchost',
  'explorer.exe', 'explorer', 'dwm.exe', 'dwm', 'fontdrvhost.exe', 'audiodg.exe',
  'sihost.exe', 'ctfmon.exe', 'conhost.exe', 'conhost', 'taskmgr.exe', 'cmd.exe',
  'powershell.exe', 'pwsh.exe', 'ncl.exe', 'electron.exe', 'java.exe', 'javaw.exe',
  'minecraft.exe', 'runtimebroker.exe', 'searchindexer.exe', 'spoolsv.exe',
]);

// 白名单：仅这些“常见的、可安全结束的后台/冗余进程”会被扫描出来供用户勾选。
// 都是非系统的第三方常驻程序；结束它们一般不影响系统运行，最多让对应软件下次重新启动。
const CLEANABLE = [
  { key: 'msedgewebview2', label: 'Edge WebView2 组件', note: '网页内嵌组件，结束一般无影响' },
  { key: 'crashpadhandler', label: '崩溃上报组件', note: '仅用于崩溃收集，可安全结束' },
  { key: 'adobeupdater', label: 'Adobe 更新程序', note: '后台更新，可安全结束' },
  { key: 'GoogleUpdate', label: 'Google 更新程序', note: '后台更新，可安全结束' },
  { key: 'Steam', label: 'Steam 客户端', note: '结束会关闭 Steam（非游戏中）' },
  { key: 'EpicGamesLauncher', label: 'Epic 启动器', note: '结束会关闭 Epic 启动器' },
  { key: 'WeChat', label: '微信', note: '结束会退出微信，请先保存聊天' },
  { key: 'QQ', label: 'QQ', note: '结束会退出 QQ，请先保存聊天' },
  { key: 'discord', label: 'Discord', note: '结束会退出 Discord' },
  { key: 'chrome', label: 'Chrome 浏览器', note: '结束会关闭 Chrome，请先保存网页' },
  { key: 'msedge', label: 'Edge 浏览器', note: '结束会关闭 Edge，请先保存网页' },
  { key: '_oneDrive', label: 'OneDrive 同步', note: '结束会暂停云同步' },
  { key: 'SearchApp', label: 'Windows 搜索', note: '结束会关闭搜索索引界面' },
  { key: 'PhoneExperienceHost', label: '手机体验主机', note: '可安全结束' },
  { key: 'GameBar', label: 'Xbox Game Bar', note: '结束会关闭游戏栏' },
  { key: 'Widgets', label: '小组件', note: '结束会关闭小组件' },
];

const CLEANABLE_KEYS = new Set(CLEANABLE.map((x) => x.key.toLowerCase()));

function isWindows() { return process.platform === 'win32'; }

function memInfo() {
  const total = os.totalmem();
  const free = os.freemem();
  return {
    platform: process.platform,
    totalMB: Math.floor(total / 1024 / 1024),
    freeMB: Math.floor(free / 1024 / 1024),
    usedMB: Math.floor((total - free) / 1024 / 1024),
    percent: total ? Math.round(((total - free) / total) * 100) : 0,
    canOptimize: isWindows(),
  };
}

function runPS(script, args, cb) {
  // -NoProfile 加快启动；-NonInteractive 防止弹窗；-EncodedCommand 太复杂，这里用 -Command 传参。
  try {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 }, cb);
  } catch (e) { cb(e); }
}

// 释放所有可访问进程的工作集（PCL 式），返回释放前后可用内存（MB）。
function releaseWorkingSet(onLog) {
  return new Promise((resolve) => {
    const before = memInfo();
    if (!isWindows()) {
      try { onLog && onLog('[内存优化] 当前系统不支持工作集释放（仅 Windows），已跳过'); } catch {}
      resolve({ ok: false, reason: 'unsupported', before, after: before, freedMB: 0 });
      return;
    }
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      'Add-Type -TypeDefinition @\'',
      'using System; using System.Runtime.InteropServices;',
      'public static class NclMem { [DllImport("psapi.dll")] public static extern bool EmptyWorkingSet(IntPtr h); }',
      '@\'',
      '$procs = Get-Process',
      'foreach ($p in $procs) { try { [NclMem]::EmptyWorkingSet($p.Handle) | Out-Null } catch {} }',
      'Write-Output "done"',
    ].join('\n');
    try { onLog && onLog('[内存优化] 正在释放进程工作集…'); } catch {}
    runPS(script, [], (err, stdout) => {
      // EmptyWorkingSet 失败多数是权限不足（系统进程），属正常；只要命令跑完就算成功。
      if (err) {
        try { onLog && onLog('[内存优化] 工作集释放未完全成功：' + (err.message || '未知错误')); } catch {}
        resolve({ ok: false, before, after: memInfo(), freedMB: 0, error: err.message });
        return;
      }
      // 稍等系统回收统计刷新
      setTimeout(() => {
        const after = memInfo();
        const freed = Math.max(0, after.freeMB - before.freeMB);
        try { onLog && onLog(`[内存优化] 完成，可用内存 ${before.freeMB} MB → ${after.freeMB} MB（释放约 ${freed} MB）`); } catch {}
        resolve({ ok: true, before, after, freedMB: freed });
      }, 250);
    });
  });
}

// 扫描可清理进程（白名单命中且非系统关键进程）。
// Windows 用 PowerShell 取进程名/PID/内存；其他平台返回空列表并标注不支持。
function scanProcesses() {
  return new Promise((resolve) => {
    if (!isWindows()) {
      resolve({ ok: true, supported: false, processes: [], reason: '仅 Windows 支持进程清理' });
      return;
    }
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      'Get-Process | ForEach-Object {',
      '  $mb = [math]::Round($_.WorkingSet64 / 1MB, 1)',
      '  "{0}|{1}|{2}" -f $_.Id, $_.ProcessName, $mb',
      '}',
    ].join('\n');
    runPS(script, [], (err, stdout) => {
      if (err) { resolve({ ok: false, error: err.message, processes: [] }); return; }
      const rows = String(stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const procs = [];
      for (const line of rows) {
        const parts = line.split('|');
        if (parts.length < 3) continue;
        const pid = parseInt(parts[0], 10);
        const name = parts[1] || '';
        const mb = parseFloat(parts[2]) || 0;
        if (!pid || !name) continue;
        const lower = name.toLowerCase();
        // 双重保险：系统关键进程 或 非白名单，一律跳过。
        if (CRITICAL.has(lower) || CRITICAL.has(name)) continue;
        if (!CLEANABLE_KEYS.has(lower)) continue;
        const meta = CLEANABLE.find((x) => x.key.toLowerCase() === lower) || {};
        procs.push({ pid, name, mb, label: meta.label || name, note: meta.note || '' });
      }
      procs.sort((a, b) => b.mb - a.mb);
      resolve({ ok: true, supported: true, processes: procs });
    });
  });
}

// 按 PID 清理用户勾选的进程。再次校验：只接受扫描白名单里的 PID 对应的进程名。
// 注意：这里用“进程名”再核一次白名单，避免调用方传入任意 PID 误杀系统进程。
function cleanProcesses(pids, onLog) {
  return new Promise((resolve) => {
    const ids = Array.isArray(pids) ? [...new Set(pids.map((x) => parseInt(x, 10)).filter((n) => n > 0))] : [];
    if (!ids.length) { resolve({ ok: true, killed: 0, skipped: 0 }); return; }
    if (!isWindows()) {
      resolve({ ok: false, reason: 'unsupported', killed: 0, skipped: ids.length });
      return;
    }
    // 先从系统拉取 PID→进程名映射，逐个校验白名单，再决定杀哪些。
    const script = [
      '$ErrorActionPreference = "SilentlyContinue"',
      'Get-Process | ForEach-Object { "{0}|{1}" -f $_.Id, $_.ProcessName }',
    ].join('\n');
    runPS(script, [], (err, stdout) => {
      if (err) { resolve({ ok: false, error: err.message, killed: 0, skipped: ids.length }); return; }
      const map = new Map();
      for (const line of String(stdout || '').split(/\r?\n/)) {
        const p = line.trim().split('|');
        if (p.length >= 2) map.set(parseInt(p[0], 10), p[1] || '');
      }
      const allowed = [];
      let skipped = 0;
      for (const pid of ids) {
        const name = map.get(pid) || '';
        const lower = name.toLowerCase();
        if (!name || CRITICAL.has(lower) || CRITICAL.has(name) || !CLEANABLE_KEYS.has(lower)) {
          skipped++;
          try { onLog && onLog(`[内存优化] 跳过 PID ${pid}（${name || '未知'}）：不在可清理白名单`); } catch {}
          continue;
        }
        allowed.push(pid);
      }
      if (!allowed.length) { resolve({ ok: true, killed: 0, skipped }); return; }
      let killed = 0;
      let done = 0;
      for (const pid of allowed) {
        execFile('taskkill.exe', ['/PID', String(pid), '/F', '/T'], { windowsHide: true, timeout: 15000 }, (e) => {
          if (!e) killed++;
          if (++done === allowed.length) {
            try { onLog && onLog(`[内存优化] 已结束 ${killed} 个多余进程，跳过 ${skipped} 个`); } catch {}
            resolve({ ok: true, killed, skipped });
          }
        });
      }
    });
  });
}

module.exports = {
  CRITICAL,
  CLEANABLE,
  memInfo,
  isWindows,
  releaseWorkingSet,
  scanProcesses,
  cleanProcesses,
};
