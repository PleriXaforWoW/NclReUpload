/**
 * loader-extra.js — 加载器兼容矩阵（V1.0.15）
 *
 * HMCL 支持 LiteLoader / OptiFine / Cleanroom / Legacy Fabric 等小众加载器。
 * NCL 主加载器（Fabric/Forge/NeoForge/Quilt）已全覆盖，这里补齐"识别与兼容诊断"：
 * 给定 MC 版本 + 目标加载器，判断能否装、需要哪个 Java、给出注意事项。
 *
 * 这是诊断层，不是安装器：真正安装仍走现有 installLoader / installFabric。
 * 对 NCL 暂不提供安装的加载器，明确告诉用户"需手动安装"，不假装能装。
 */

/** MC 版本 → 所需 Java 主版本（简化规则，够用） */
function requiredJava(mcVersion) {
  const v = String(mcVersion || '').match(/(\d+)\.(\d+)/);
  if (!v) return 8;
  const major = Number(v[1]);
  const minor = Number(v[2]);
  if (major > 1) return 21;            // 1.21+ 需 Java 21（1.20.5+ 实际也是，下面细分）
  if (major === 1 && minor >= 21) return 21;
  if (major === 1 && minor >= 18) return 17;
  if (major === 1 && minor >= 13) return 17; // 1.13+ 官方推荐 17，8 也能跑多数
  return 8;
}

/** 各加载器的 MC 版本支持范围与安装能力 */
const LOADERS = {
  fabric: { label: 'Fabric', min: '1.14', max: null, installable: true, note: '轻量、更新快，推荐大多数玩家' },
  forge: { label: 'Forge', min: '1.7', max: null, installable: true, note: '生态最大，大型整合包首选' },
  neoforge: { label: 'NeoForge', min: '1.20.2', max: null, installable: true, note: 'Forge 社区分支，1.20.2+ 可用' },
  quilt: { label: 'Quilt', min: '1.14', max: null, installable: true, note: 'Fabric 分支，兼容大部分 Fabric 模组' },
  optifine: { label: 'OptiFine', min: '1.7', max: '1.21', installable: true, note: '画质与帧数优化；部分版本需与 Forge 共存' },
  liteloader: { label: 'LiteLoader', min: '1.7', max: '1.12.2', installable: false, note: '仅老版本；NCL 可识别但需手动安装' },
  cleanroom: { label: 'Cleanroom', min: '1.12.2', max: '1.12.2', installable: false, note: 'Forge 1.12.2 分支；需手动安装' },
  legacyfabric: { label: 'Legacy Fabric', min: '1.6', max: '1.13', installable: false, note: '老版本 Fabric；需手动安装' },
};

/** 版本比较：a 是否 <= b（按数字段） */
function le(a, b) {
  if (!b) return true;
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x < y) return true;
    if (x > y) return false;
  }
  return true;
}
function ge(a, b) {
  if (!b) return true;
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return true;
}

/** 诊断某个 MC 版本能否用某加载器 */
function check(mcVersion, loader) {
  const key = String(loader || '').toLowerCase().replace(/[^a-z]/g, '');
  const l = LOADERS[key];
  if (!l) return { ok: false, supported: false, reason: `未知加载器：${loader}` };
  const mc = String(mcVersion || '');
  const inRange = ge(mc, l.min) && le(mc, l.max);
  const java = requiredJava(mc);
  if (!inRange) {
    return { ok: false, supported: false, loader: l.label, java, reason: `${l.label} 不支持 MC ${mc}（范围 ${l.min}${l.max ? ' ~ ' + l.max : ' +'}）` };
  }
  return {
    ok: true,
    supported: true,
    loader: l.label,
    key,
    java,
    installable: l.installable,
    note: l.note,
    reason: l.installable ? `${l.label} 可用于 ${mc}，NCL 可一键安装` : `${l.label} 可用于 ${mc}，但 NCL 暂不提供一键安装，需手动放入版本目录`,
  };
}

/** 列出某 MC 版本所有可用加载器 */
function available(mcVersion) {
  const out = [];
  for (const key of Object.keys(LOADERS)) {
    const r = check(mcVersion, key);
    if (r.supported) out.push({ key, label: r.loader, installable: r.installable, note: r.note });
  }
  return out;
}

module.exports = { LOADERS, requiredJava, check, available, le, ge };
