'use strict';
/**
 * 模组更新（1.12.8）—— 本地扫描 + 纯逻辑，本模块不发起网络请求。
 * 网络查询由 main.js 的 fetchJSON 完成后把结果喂给 planUpdates。
 *
 * 支持：Fabric(fabric.mod.json) / Forge(mods.toml) / 老版(mcmod.info) 元数据读取；
 *       SHA1 反查已装版本；按 MC 版本 + 加载器过滤候选；语义化版本比较。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

function sha1File(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

function parseJsonSafe(t) { try { return JSON.parse(t); } catch { return null; } }

/** 极简 TOML 取值：只取 [[mods]] 段顶层 key = "value"。 */
function tomlValue(text, key) {
  const m = new RegExp('^\\s*' + key + '\\s*=\\s*"([^"]*)"', 'm').exec(text || '');
  return m ? m[1] : '';
}

/** 读取单个 jar 的模组元数据（不会抛异常）。 */
function readModMeta(file) {
  const out = {
    file: path.basename(file), fileName: path.basename(file),
    id: '', name: '', version: '', loader: '', mcVersion: '',
    sha1: '', disabled: /\.disabled$/i.test(file), size: 0,
  };
  try { out.size = fs.statSync(file).size; } catch {}
  try { out.sha1 = sha1File(file); } catch {}
  let zip;
  try { zip = new AdmZip(file); } catch { return out; }
  const read = (name) => {
    try {
      const e = zip.getEntries().find((x) => x.entryName.toLowerCase() === name);
      return e ? e.getData().toString('utf8') : '';
    } catch { return ''; }
  };

  const fab = parseJsonSafe(read('fabric.mod.json'));
  if (fab) {
    out.id = String(fab.id || '');
    out.name = String(fab.name || fab.id || '');
    out.version = String(fab.version || '');
    out.loader = 'fabric';
    const dep = fab.depends || {};
    out.mcVersion = String(dep.minecraft || '');
    return out;
  }

  const toml = read('meta-inf/mods.toml') || read('mods.toml');
  if (toml) {
    out.loader = /neoforge/i.test(toml) ? 'neoforge' : 'forge';
    out.id = tomlValue(toml, 'modId');
    out.name = tomlValue(toml, 'displayName') || out.id;
    out.version = tomlValue(toml, 'version');
    return out;
  }

  const info = parseJsonSafe(read('mcmod.info'));
  if (info) {
    const m = Array.isArray(info) ? info[0] : (info.modList && info.modList[0]) || info;
    // mcmod.info 可能是空数组 [] 或空 modList，此时 m 为 undefined，
    // 直接读 m.modid 会抛 TypeError 并中断整个 scanMods，需安全返回。
    if (!m || typeof m !== 'object') return out;
    out.id = String(m.modid || m.id || '');
    out.name = String(m.name || out.id);
    out.version = String(m.version || '');
    out.loader = 'forge';
  }
  return out;
}

/** 扫描 mods 目录（含 .disabled），返回元数据数组。 */
function scanMods(modsDir) {
  let names = [];
  try { names = fs.readdirSync(modsDir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!/\.jar(\.disabled)?$/i.test(n)) continue;
    const abs = path.join(modsDir, n);
    try { if (!fs.statSync(abs).isFile()) continue; } catch { continue; }
    const meta = readModMeta(abs);
    if (!meta.name) meta.name = n.replace(/\.jar(\.disabled)?$/i, '');
    out.push(meta);
  }
  return out.sort((a, b) => a.fileName.localeCompare(b.fileName));
}

/** 拆成可比较的数字/字符串片段，兼容 1.20.4、0.5.0-beta.3、v2.1 等。 */
function versionParts(v) {
  return String(v || '').toLowerCase().replace(/^[v]/, '')
    .split(/[.\-+_]/).filter(Boolean)
    .map((s) => (/^\d+$/.test(s) ? Number(s) : s));
}

/** 返回 1 / 0 / -1；纯数字段优先，预发布版本视为更旧。 */
function compareVersions(a, b) {
  const A = versionParts(a), B = versionParts(b);
  const n = Math.max(A.length, B.length);
  for (let i = 0; i < n; i++) {
    // 缺失的数字段按 0 处理，让 1.20 与 1.20.0 相等
    const x = A[i] === undefined ? 0 : A[i];
    const y = B[i] === undefined ? 0 : B[i];
    if (x === y) continue;
    const pre = (v) => typeof v === 'string' && /^(beta|alpha|rc|pre|snapshot)/i.test(v);
    if (pre(x) && !pre(y)) return -1;   // 预发布版本更旧
    if (pre(y) && !pre(x)) return 1;
    const xn = typeof x === 'number', yn = typeof y === 'number';
    if (xn && yn) return x > y ? 1 : -1;
    if (xn !== yn) return xn ? 1 : -1;
    return String(x) > String(y) ? 1 : -1;
  }
  return 0;
}

/** 候选版本是否兼容当前游戏版本与加载器。 */
function isCompatible(version, mcVersion, loader) {
  if (!version || typeof version !== 'object') return false;
  if (mcVersion) {
    const gv = version.game_versions || version.gameVersions || [];
    if (Array.isArray(gv) && gv.length && !gv.includes(mcVersion)) return false;
  }
  if (loader) {
    const ls = version.loaders || version.loader || [];
    const arr = Array.isArray(ls) ? ls : [ls];
    const norm = loader.toLowerCase() === 'quilt' ? ['quilt', 'fabric'] : [loader.toLowerCase()];
    if (arr.length && !arr.some((l) => norm.includes(String(l).toLowerCase()))) return false;
  }
  return true;
}

/**
 * 从候选版本里挑一个比当前更新的兼容版本。
 * 优先 release，其次 beta/alpha；同类型取版本号最大者。
 */
function pickNewer(currentVersion, candidates, opts) {
  const o = opts || {};
  const ok = (candidates || []).filter((v) => isCompatible(v, o.mcVersion, o.loader));
  const newer = ok.filter((v) => compareVersions(v.version_number || v.versionNumber || v.number, currentVersion) > 0);
  if (!newer.length) return null;
  const rank = (v) => {
    const t = String(v.version_type || v.versionType || 'release').toLowerCase();
    return t === 'release' ? 0 : t === 'beta' ? 1 : 2;
  };
  newer.sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r) return r;
    return compareVersions(b.version_number || b.versionNumber || b.number, a.version_number || a.versionNumber || a.number);
  });
  return newer[0];
}

/**
 * 生成更新计划。
 * @param {Array} mods scanMods 结果
 * @param {Object} lookups { [sha1]: { projectId, currentVersion, versions:[] } }
 */
function planUpdates(mods, lookups, opts) {
  const o = opts || {};
  const plan = [];
  for (const m of mods) {
    const hit = lookups[m.sha1];
    if (!hit) { plan.push({ ...m, status: 'unknown' }); continue; }
    const cur = hit.currentVersion || m.version;
    const newest = pickNewer(cur, hit.versions, { mcVersion: o.mcVersion || m.mcVersion, loader: o.loader || m.loader });
    if (!newest) { plan.push({ ...m, status: 'latest', currentVersion: cur, projectId: hit.projectId }); continue; }
    const v = newest.version_number || newest.versionNumber || newest.number;
    const file = (newest.files || []).find((f) => f.primary) || (newest.files || [])[0];
    plan.push({
      ...m, status: 'updatable', currentVersion: cur, newVersion: v,
      projectId: hit.projectId, versionId: newest.id,
      downloadUrl: file && file.url, fileNameNew: file && file.filename,
      sha1New: file && file.hashes && file.hashes.sha1,
    });
  }
  return {
    plan,
    summary: {
      total: mods.length,
      updatable: plan.filter((p) => p.status === 'updatable').length,
      latest: plan.filter((p) => p.status === 'latest').length,
      unknown: plan.filter((p) => p.status === 'unknown').length,
    },
  };
}

/** 更新前备份旧 jar，返回备份文件名。 */
function backupName(fileName) {
  return fileName + '.nclbak';
}

module.exports = {
  sha1File, readModMeta, scanMods, versionParts, compareVersions,
  isCompatible, pickNewer, planUpdates, backupName,
};
