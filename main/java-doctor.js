'use strict';

// Java 环境诊断模块：解析 java -version 输出、判断与 MC 版本的兼容性、给出建议。
// 纯逻辑：进程执行由 main.js 注入 deps，便于测试。

// 从 java -version 的 stderr 解析版本信息
// 典型输出：
//   openjdk version "17.0.8" 2023-07-18
//   java version "1.8.0_372"
//   openjdk 21.0.2 2024-01-16
function parseVersion(output) {
  const text = String(output || '');
  const out = { raw: text.trim(), major: 0, full: '', vendor: '', bits: 64 };
  let m = text.match(/(?:java|openjdk|temurin|zulu|graalvm)\s+version\s+"?([^"\r\n]+)"?/i);
  if (!m) m = text.match(/\b(1\.[89]|9|1[0-9]|2[0-9]|3[0-9])(?:[.\-_][^\s"]+)*/);
  if (m) {
    const v = m[1];
    out.full = v;
    if (/^1\.(\d+)/.test(v)) out.major = parseInt(v.match(/^1\.(\d+)/)[1], 10);
    else out.major = parseInt(v.split(/[.\-_]/)[0], 10);
  }
  if (/64-?[Bb]it|x86_64|amd64|aarch64/i.test(text)) out.bits = 64;
  else if (/32-?[Bb]it/i.test(text)) out.bits = 32;
  const vm = text.match(/OpenJDK|Java HotSpot|Eclipse Temurin|Zulu|GraalVM/i);
  if (vm) out.vendor = vm[0];
  return out;
}

// MC 版本 -> 需要的 Java 主版本
function requiredJava(mcVersion) {
  const v = String(mcVersion || '');
  const m = v.match(/(\d+)\.(\d+)/);
  if (!m) return { major: 8, reason: '无法识别版本，按最低要求 Java 8 处理' };
  const major = parseInt(m[1], 10);
  const minor = parseInt(m[2], 10);
  if (major > 1) return { major: 17, reason: `${v} 需要 Java 17+` };
  if (minor >= 18) return { major: 17, reason: `1.${minor} 需要 Java 17+` };
  if (minor >= 13) return { major: 8, reason: `1.${minor} 可用 Java 8，Java 17+ 兼容性更好` };
  return { major: 8, reason: `1.${minor} 使用 Java 8` };
}

// 加载器对 Java 的额外要求
function loaderJava(loader, loaderVersion) {
  const l = String(loader || '').toLowerCase();
  if (l === 'neoforge') return { major: 21, reason: 'NeoForge 需要 Java 21' };
  if (l === 'forge') {
    const m = String(loaderVersion || '').match(/(\d+)/);
    const n = m ? parseInt(m[1], 10) : 0;
    if (n >= 48) return { major: 21, reason: 'Forge 48+ 需要 Java 21' };
    if (n >= 43) return { major: 17, reason: 'Forge 43+ 需要 Java 17' };
    return { major: 8, reason: 'Forge 老版本可用 Java 8' };
  }
  if (l === 'fabric' || l === 'quilt') return { major: 17, reason: 'Fabric/Quilt 推荐 Java 17+' };
  return null;
}

// 综合诊断
function diagnose(javaInfo, mcVersion, loader, loaderVersion) {
  const java = javaInfo.major ? javaInfo : parseVersion(javaInfo.raw || javaInfo.output || '');
  const need = requiredJava(mcVersion);
  const lneed = loaderJava(loader, loaderVersion);
  const required = lneed && lneed.major > need.major ? lneed : need;
  const warnings = [];
  const tips = [];

  if (!java.major) {
    warnings.push({ level: 'high', msg: '无法解析 Java 版本，请确认路径指向 java.exe' });
  } else {
    if (java.major < required.major) {
      warnings.push({ level: 'high', msg: `当前 Java ${java.major}，但 ${mcVersion || '游戏'} 需要 Java ${required.major}+` });
    } else if (java.major > required.major + 4) {
      tips.push(`Java ${java.major} 远高于所需的 ${required.major}，某些老模组可能不兼容`);
    }
    if (java.bits === 32) {
      warnings.push({ level: 'high', msg: '检测到 32 位 Java，无法分配超过 1.5GB 内存，建议换 64 位' });
    }
  }
  if (lneed && java.major && java.major < lneed.major) {
    warnings.push({ level: 'high', msg: `${loader} 要求 Java ${lneed.major}+，当前 ${java.major}` });
  }
  tips.push(required.reason);
  if (lneed && lneed.major > need.major) tips.push(lneed.reason);

  return {
    ok: true,
    java: { major: java.major, full: java.full, vendor: java.vendor, bits: java.bits },
    requirement: required,
    compatible: java.major >= required.major && java.bits === 64,
    warnings, tips,
    jdkDownload: `https://www.java.com/download/`,
  };
}

// 给出推荐的 Java 主版本列表（用于 UI 下拉）
function supportedJavas() {
  return [
    { major: 8, label: 'Java 8', note: '老版本 1.16.5 及以下' },
    { major: 17, label: 'Java 17', note: '1.18 ~ 1.20.4，兼容性最好' },
    { major: 21, label: 'Java 21', note: '1.20.5+ / NeoForge' },
  ];
}

module.exports = { parseVersion, requiredJava, loaderJava, diagnose, supportedJavas };
