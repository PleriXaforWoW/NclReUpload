'use strict';

/* 单局启动附加选项（v1.12.5）
 *
 * 这里只放纯函数：不依赖 Electron、不读写文件、不启动进程。
 * 主进程 main.js 调用这些函数把「版本设置」里的单局选项翻译成
 * 真实的 JVM 参数 / 游戏参数 / 进程行为，方便单独验证。
 */

// 垃圾回收器：显式选择时追加在最后，JVM 以最后一个 -XX:+Use*GC 为准，
// 因此这里会覆盖「JVM 优化预设」里附带的 GC 选择。
const GC_FLAGS = {
  g1: ['-XX:+UseG1GC'],
  zgc: ['-XX:+UseZGC'],
  shenandoah: ['-XX:+UseShenandoahGC'],
  parallel: ['-XX:+UseParallelGC'],
  serial: ['-XX:+UseSerialGC'],
};

function gcFlags(vs) {
  const v = vs && vs.gcType;
  return GC_FLAGS[v] ? GC_FLAGS[v].slice() : [];
}

function applyJvmExtras(vs, jvmArgs) {
  const out = Array.isArray(jvmArgs) ? jvmArgs.slice() : [];
  out.push(...gcFlags(vs));
  const agent = String((vs && vs.javaAgent) || '').trim();
  if (agent) out.push('-javaagent:' + agent);
  return out;
}

// 快速进入（Quick Play）是 1.20 起加入的正式启动参数，老版本加上会被
// 当成未知参数，因此这里只在 1.20+ 生效。
function mcSupportsQuickPlay(versionId) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(versionId || ''));
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a > 1 || (a === 1 && b >= 20);
}

const QUICK_PLAY_FLAGS = {
  singleplayer: '--quickPlaySingleplayer',
  multiplayer: '--quickPlayMultiplayer',
  realms: '--quickPlayRealms',
  path: '--quickPlayPath',
};

function applyGameExtras(vs, gameArgs, versionId) {
  const out = Array.isArray(gameArgs) ? gameArgs.slice() : [];
  if (vs && vs.demoMode && !out.includes('--demo')) out.push('--demo');
  const mode = (vs && vs.quickPlayMode) || 'off';
  const target = String((vs && vs.quickPlayTarget) || '').trim();
  if (mode !== 'off' && target && mcSupportsQuickPlay(versionId)) {
    const flag = QUICK_PLAY_FLAGS[mode];
    if (flag) out.push(flag, target);
  }
  return out;
}

// 自定义环境变量：每行 KEY=VALUE，忽略空行与 # 注释。
function parseEnvVars(text) {
  const env = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(s);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

// Java 包装命令：把原本的 java 可执行文件作为参数接在包装命令后面。
// 例如填 `gamemoderun` 时，实际执行 gamemoderun <java> <jvm参数> <主类> <游戏参数>。
function buildSpawnCommand(vs, javaPath, finalArgs, splitArgs) {
  const args = Array.isArray(finalArgs) ? finalArgs.slice() : [];
  const wrapper = String((vs && vs.wrapperCommand) || '').trim();
  if (!wrapper) return { command: javaPath, args };
  const parts = typeof splitArgs === 'function' ? splitArgs(wrapper) : wrapper.split(/\s+/);
  if (!parts || !parts.length) return { command: javaPath, args };
  return { command: parts[0], args: parts.slice(1).concat([javaPath], args) };
}

// 进程优先级：Node 的 os.setPriority 在 Windows / Linux 均可用，
// 数值越大优先级越低（低=10，正常=0，高=-10）；取不到时返回 null 表示不调整。
const PRIORITY_MAP = { low: 10, normal: 0, high: -10 };
function priorityValue(vs) {
  const v = vs && PRIORITY_MAP[vs.processPriority];
  return v === undefined ? null : v;
}

module.exports = {
  GC_FLAGS,
  QUICK_PLAY_FLAGS,
  gcFlags,
  applyJvmExtras,
  mcSupportsQuickPlay,
  applyGameExtras,
  parseEnvVars,
  buildSpawnCommand,
  priorityValue,
};
