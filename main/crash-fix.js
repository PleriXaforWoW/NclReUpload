'use strict';
/**
 * 离线崩溃诊断 + 一键修复（1.12.8）。
 *
 * ai-rules.js 已有 12 条规则，但所有 solutions 的 actions 都是空数组 ——
 * 也就是只能给文字建议、不能动手。本模块做两件事：
 *  1. 补充 6 条 ai-rules 没覆盖的现代崩溃特征（光影 / OptiFine 冲突 / 重复模组…）
 *  2. 把命中结果映射成可执行的 fix（改设置、禁用模组、备份存档）
 *
 * 全程离线、纯逻辑；文件类动作由 main.js 落地，本模块只产出动作描述。
 */
const { analyzeByRules, RULES } = require('./ai-rules');

/** 增量规则：ai-rules 未覆盖的常见场景。 */
const EXTRA_RULES = [
  {
    id: 'optifine_sodium',
    test: /optifine.*(sodium|iris|rubidium|embeddium)|(sodium|iris|rubidium|embeddium).*optifine|Cannot mix.*optifine/i,
    title: 'OptiFine 与 Sodium / Iris 类渲染优化模组冲突',
    detail: '两者都改写同一批渲染类，同时安装几乎必然在启动时 Mixin 崩溃。',
    fixes: [{ kind: 'disableMod', label: '禁用 OptiFine（保留 Sodium / Iris）', target: 'optifine' }],
  },
  {
    id: 'shaderpack',
    test: /shaderpack|shadersmod|iris.*shader|Oculus.*shader|GLSL.*(error|compile)|Failed to compile.*shader/i,
    title: '光影包 / 着色器编译失败',
    detail: '光影包与显卡驱动、渲染模组或游戏版本不匹配，导致 GLSL 编译失败。',
    fixes: [{ kind: 'addJvmArg', label: '追加 -Dncl.noShaders=1 规避', arg: '-Dncl.noShaders=1' }],
  },
  {
    id: 'duplicate_mod',
    test: /DuplicateMod|duplicate mod|already.*mod.*id|Duplicate mod id|mod id.*already/i,
    title: '重复安装同一个模组',
    detail: 'mods 目录里有相同 modId 的多个 jar（常见于手动更新后没删旧版）。',
    fixes: [{ kind: 'scanDuplicates', label: '扫描并列出重复模组' }],
  },
  {
    id: 'disk_space',
    test: /No space left on device|Not enough space|磁盘空间不足|IOException.*space/i,
    title: '磁盘空间不足',
    detail: '游戏写入存档或日志时磁盘已满。',
    fixes: [{ kind: 'openGameDir', label: '打开游戏目录清理空间' }],
  },
  {
    id: 'auth_failed',
    test: /Invalid session|Authentication.*fail|Failed to verify|authlib|multiplayer.*disabled|Not validated/i,
    title: '账户会话失效 / 正版验证失败',
    detail: '令牌过期或会话无效，通常需要重新登录一次。',
    fixes: [{ kind: 'relogin', label: '重新登录当前账户' }],
  },
  {
    id: 'world_tick',
    test: /Ticking entity|Entity.*UUID|Corrupted.*chunk|ticking block entity/i,
    title: '实体 / 区块数据异常导致崩溃',
    detail: '某个存档内的实体或区块数据损坏，进入该世界即崩溃。',
    fixes: [{ kind: 'backupWorld', label: '先备份存档再排查' }],
  },
];

/** 把 ai-rules 的 solution 标题映射为可执行动作。 */
const SOLUTION_FIXES = {
  '提高分配内存': [{ kind: 'setMemory', label: '把分配内存提到 4096 MB', patch: { memory: 4096 } }],
  '启用模组隔离': [{ kind: 'setFlag', label: '启用版本隔离', patch: { isolation: true } }],
  '重置分辨率与全屏': [{ kind: 'setFlag', label: '重置为 854×480 窗口模式', patch: { width: 854, height: 480, fullscreen: false } }],
  '尝试加 JVM 参数规避': [{ kind: 'addJvmArg', label: '追加 -XX:+UseG1GC', arg: '-XX:+UseG1GC' }],
  '备份并回滚存档': [{ kind: 'backupWorld', label: '备份当前存档' }],
  '补齐依赖': [{ kind: 'scanDependencies', label: '扫描缺失前置依赖' }],
  '重新下载损坏的模组': [{ kind: 'scanMods', label: '重新扫描模组' }],
  '更新或回退冲突模组': [{ kind: 'checkUpdates', label: '检查模组更新' }],
  '排查冲突组合': [{ kind: 'scanMods', label: '列出已装模组' }],
  '切换到匹配的 Java': [{ kind: 'pickJava', label: '选择匹配的 Java' }],
  '更新显卡驱动': [{ kind: 'setFlag', label: '临时关闭全屏以规避', patch: { fullscreen: false } }],
};

/** 补丁应用到 settings（纯函数，返回新对象，不改入参）。 */
function applySettingsPatch(settings, patch) {
  const s = JSON.parse(JSON.stringify(settings || {}));
  const before = {};
  if (!s.global) s.global = {};
  for (const [k, v] of Object.entries(patch || {})) {
    before[k] = s.global[k];
    s.global[k] = v;
  }
  return { settings: s, before, changed: Object.keys(patch || {}).filter((k) => before[k] !== (patch || {})[k]) };
}

/**
 * 离线诊断入口。
 * @param {string} logText 崩溃日志全文（或尾部若干行）
 * @param {object} ctx 可选：{ exitCode, signal, memoryMB, jvmArgs, settings }
 */
function diagnose(logText, ctx) {
  const c = ctx || {};
  const text = String(logText || '');
  const base = analyzeByRules({ logTail: text, exitCode: c.exitCode, signal: c.signal, memoryMB: c.memoryMB, jvmArgs: c.jvmArgs, settings: c.settings });

  const causes = (base.causes || []).map((x) => ({ ...x }));
  const solutions = (base.solutions || []).map((x) => ({ ...x }));
  const fixes = [];
  const seenCause = new Set();
  const seenFix = new Set();

  for (const r of EXTRA_RULES) {
    if (!r.test.test(text)) continue;
    causes.push({ title: r.title, detail: r.detail });
    for (const f of r.fixes || []) {
      const key = f.kind + ':' + (f.label || '');
      if (!seenFix.has(key)) { seenFix.add(key); fixes.push({ ...f, ruleId: r.id }); }
    }
  }

  for (const s of solutions) {
    for (const f of SOLUTION_FIXES[s.title] || []) {
      const key = f.kind + ':' + (f.label || '');
      if (!seenFix.has(key)) { seenFix.add(key); fixes.push({ ...f, solution: s.title }); }
    }
  }

  // 去重 causes
  const uniqCauses = causes.filter((x) => {
    if (seenCause.has(x.title)) return false;
    seenCause.add(x.title); return true;
  });

  return {
    matched: uniqCauses.length > 0,
    causes: uniqCauses,
    solutions,
    fixes,
    summary: uniqCauses.length
      ? `离线匹配到 ${uniqCauses.length} 类问题，最可能是「${uniqCauses[0].title}」，可执行修复 ${fixes.length} 项`
      : '未匹配到已知崩溃特征，建议查看完整日志或联网 AI 分析',
    ruleCount: ruleCatalog().total,
  };
}

/** 规则清单，供 UI 展示「离线能识别什么」。 */
function ruleCatalog() {
  const fromBase = RULES.filter((r) => !r.fallback).map((r) => ({ id: r.id, title: r.title }));
  const extra = EXTRA_RULES.map((r) => ({ id: r.id, title: r.title, extra: true }));
  return { total: fromBase.length + extra.length, rules: [...fromBase, ...extra] };
}

module.exports = { diagnose, applySettingsPatch, ruleCatalog, EXTRA_RULES };
