'use strict';

// 启动命令预览与诊断模块。
// 把最终的 Java 启动命令拆成可读片段，标注每一段的作用，检测常见风险参数。
// 纯逻辑：不执行命令、不改文件，只做字符串分析与建议，保证零副作用。

// 把命令行按引号感知切分
function tokenize(cmd) {
  const out = [];
  let cur = '';
  let quote = null;
  const src = String(cmd || '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    // 仅在引号内、且反斜杠后面紧跟同一个引号时也当作转义（\"），
    // 其余反斜杠按普通字符保留 —— Windows 路径必须这样。
    if (quote && ch === '\\' && src[i + 1] === quote) { cur += quote; i++; continue; }
    if (quote) {
      if (ch === quote) { quote = null; } else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

// JVM 参数分类标注
function classifyArg(arg) {
  if (arg === '-Xmx' || arg.startsWith('-Xmx')) return { kind: 'memory', label: '最大堆内存' };
  if (arg === '-Xms' || arg.startsWith('-Xms')) return { kind: 'memory', label: '初始堆内存' };
  if (arg === '-Xss' || arg.startsWith('-Xss')) return { kind: 'memory', label: '栈大小' };
  if (arg.startsWith('-XX:+Use')) return { kind: 'gc', label: 'GC 收集器' };
  if (arg.startsWith('-XX:MaxGCPauseMillis')) return { kind: 'gc', label: 'GC 暂停目标' };
  if (arg.startsWith('-XX:')) return { kind: 'tweak', label: 'JVM 调优' };
  if (arg.startsWith('-D')) return { kind: 'property', label: '系统属性' };
  if (arg.startsWith('-javaagent:')) return { kind: 'agent', label: 'Java Agent' };
  if (arg.includes('lwjgl') || arg.includes('librarypath')) return { kind: 'native', label: '原生库路径' };
  if (arg === '-cp' || arg === '-classpath') return { kind: 'classpath', label: '类路径' };
  return { kind: 'other', label: '参数' };
}

// 解析命令为结构化片段
function explain(cmd) {
  const tokens = tokenize(cmd);
  const segments = [];
  let phase = 'prefix';
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    let seg;
    if (phase === 'prefix' && /java(w)?(\.exe)?$/i.test(t)) {
      seg = { index: i, raw: t, kind: 'java', label: 'Java 可执行文件' };
      phase = 'jvm';
    } else if (t === '-cp' || t === '-classpath') {
      seg = { index: i, raw: t, kind: 'classpath', label: '类路径声明' };
      const next = tokens[i + 1];
      if (next) { seg.detail = next.length > 120 ? next.slice(0, 120) + '…' : next; i++; }
      phase = 'main';
    } else if (phase === 'jvm') {
      const c = classifyArg(t);
      seg = { index: i, raw: t, kind: c.kind, label: c.label };
      // 主类名通常紧跟 -cp 之后
    } else {
      seg = { index: i, raw: t, kind: 'arg', label: phase === 'main' ? '主类 / 程序参数' : '参数' };
    }
    segments.push(seg);
  }
  return segments;
}

// 风险检测
function analyze(cmd, ctx = {}) {
  const tokens = tokenize(cmd);
  const warnings = [];
  const tips = [];
  const joined = tokens.join(' ');

  const xmx = tokens.find((t) => /^-Xmx/i.test(t));
  const xms = tokens.find((t) => /^-Xms/i.test(t));
  const memMB = xmx ? parseMem(xmx.slice(4)) : 0;
  const sysMB = Number(ctx.totalMemoryMB) || 0;

  if (xmx && memMB) {
    if (sysMB && memMB > sysMB * 0.8) warnings.push({ level: 'high', msg: `分配内存 ${memMB}MB 超过物理内存 80%（${sysMB}MB），可能导致卡顿或崩溃` });
    if (xms && parseMem(xms.slice(4)) > memMB) warnings.push({ level: 'high', msg: '初始内存（-Xms）大于最大内存（-Xmx），启动会失败' });
    if (memMB < 1024) tips.push('分配内存低于 1GB，大型整合包可能内存不足');
    if (sysMB && memMB < sysMB * 0.3 && memMB < 2048) tips.push('分配内存偏少，可适当提高以改善流畅度');
  } else {
    tips.push('未显式设置 -Xmx，游戏将使用 JVM 默认值');
  }

  if (/\b(Djava|jre|javaw)\b/i.test(joined) && !/bin(\\|\\\/)java/i.test(joined)) {
    tips.push('Java 路径看起来不是标准 java.exe，请确认可执行');
  }
  if (tokens.some((t) => /-Dfml\.ignoreModVersions=true/i.test(t))) {
    warnings.push({ level: 'medium', msg: '启用了忽略模组版本检查，可能出现兼容性问题' });
  }
  if (tokens.some((t) => /-Dforge\.logging\..*=off/i.test(t))) {
    warnings.push({ level: 'low', msg: '关闭了部分日志，排错时建议开启' });
  }
  const gc = tokens.filter((t) => /-XX:\+Use.*GC/i.test(t));
  if (gc.length > 1) warnings.push({ level: 'medium', msg: `指定了多个 GC 收集器（${gc.join(' ')}），后一个会覆盖前一个` });

  // 常见的 Java 8 vs 高版本不兼容参数
  if (ctx.javaMajor && ctx.javaMajor >= 17) {
    if (tokens.some((t) => /UseConcMarkSweepGC|CMS/i.test(t))) {
      warnings.push({ level: 'high', msg: 'CMS 收集器在 Java 17+ 已移除，会导致启动失败' });
    }
    if (tokens.some((t) => /-Xverify:none/i.test(t))) {
      tips.push('Java 17+ 忽略 -Xverify:none，可移除');
    }
  }
  if (ctx.javaMajor && ctx.javaMajor <= 8) {
    if (tokens.some((t) => /UseZGC|UseShenandoahGC/i.test(t))) {
      warnings.push({ level: 'high', msg: 'ZGC / Shenandoah 在 Java 8 不可用，会导致启动失败' });
    }
  }

  return {
    ok: true, tokenCount: tokens.length,
    segments: explain(cmd),
    memoryMB: memMB,
    warnings, tips,
    healthy: warnings.filter((w) => w.level === 'high').length === 0,
  };
}

function parseMem(s) {
  const m = String(s || '').match(/(\d+)\s*([kKmMgG])?/);
  if (!m) return 0;
  const n = parseInt(m[1], 10);
  const u = (m[2] || 'm').toLowerCase();
  if (u === 'g') return n * 1024;
  if (u === 'k') return Math.round(n / 1024);
  return n;
}

module.exports = { tokenize, classifyArg, explain, analyze, parseMem };
