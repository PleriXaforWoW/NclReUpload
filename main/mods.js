'use strict';
/**
 * 模组管理（V1.0.2）
 *
 * 磁盘上的两态：
 *   foo.jar            → 启用（Forge / Fabric / NeoForge 只加载 .jar）
 *   foo.jar.off        → 禁用（本版统一后缀；内容仍是原 jar，随时可切回）
 *   foo.jar.disabled   → 旧版留下的禁用后缀，只做识别与兼容，不再主动产生
 *
 * 设计要点：
 *  - 纯函数（状态判定 / 配对 / 统计）与 IO 分离，便于离线单测
 *  - 所有来自渲染进程的文件名都经 safeJoin 校验，拒绝路径分隔符、.. 与越界
 *  - 「更新并禁用旧版」先下载到临时文件并校验，再禁用旧版、最后落位；失败整体回滚
 *  - 元数据复用 mod-updater 的解析（fabric.mod.json / mods.toml / mcmod.info）
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const modUpdater = require('./mod-updater');

const OFF_SUFFIX = '.off';
const LEGACY_OFF_SUFFIX = '.disabled';
const MOD_FILE_RE = /\.jar(\.off|\.disabled)?$/i;

/** 判定文件名属于哪种状态；非模组文件返回 null。纯函数。 */
function stateOf(name) {
  if (typeof name !== 'string' || !name) return null;
  if (/[/\\]/.test(name) || name === '.' || name === '..') return null;
  if (!MOD_FILE_RE.test(name)) return null;
  const m = /\.(off|disabled)$/i.exec(name);
  const suffix = m ? m[1].toLowerCase() : '';
  return {
    enabled: !suffix,
    suffix,
    // 去掉禁用后缀后的启用名，如 foo.jar.off -> foo.jar
    base: suffix ? name.slice(0, name.length - suffix.length - 1) : name,
  };
}

/** 规范化为启用名 / 禁用名。纯函数。 */
function enabledName(name) { const s = stateOf(name); return s ? s.base : null; }
function disabledName(name) { const s = stateOf(name); return s ? s.base + OFF_SUFFIX : null; }

/** 安全的路径拼接：只接受 mods 目录内的单个模组文件名。 */
function safeJoin(modsDir, name) {
  const s = stateOf(name);
  if (!s) throw new Error('非法的模组文件名：' + name);
  if (path.basename(name) !== name) throw new Error('非法的模组文件名：' + name);
  const root = path.resolve(modsDir);
  const p = path.resolve(path.join(root, name));
  if (path.dirname(p) !== root) throw new Error('路径越界：' + name);
  return path.join(root, name);
}

function sha1File(file) {
  return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
}

function fmtSize(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(1) + ' MB';
}

/** 同 ID 多个启用态 = 可能重复安装，仅提示不自动处理。纯函数。 */
function findConflicts(mods) {
  const byId = new Map();
  for (const m of (mods || [])) {
    if (!m.enabled || !m.id) continue;
    const k = String(m.id).toLowerCase();
    if (!byId.has(k)) byId.set(k, []);
    byId.get(k).push(m.fileName);
  }
  return [...byId.entries()]
    .filter(([, files]) => files.length > 1)
    .map(([id, files]) => ({ id, files }));
}

/** 去掉文件名里的版本号 / 加载器字样，用于无 ID 时的兜底配对。纯函数。 */
function stripVersion(s) {
  return String(s || '').toLowerCase()
    .replace(/[-_\s]?(fabric|forge|neoforge|quilt)[-_\s]?/gi, '')
    .replace(/[-_\s]?v?\d+(?:\.\d+){1,4}(?:[-+._a-z0-9]*)?/gi, '')
    .replace(/[^a-z0-9\u4e00-\u9fa5]/g, '');
}

/**
 * 找出与「新版本」同模组的启用态旧文件。纯函数。
 * 有 modId 时按 ID 精确匹配；无 ID 时退化为主干文件名匹配。
 */
function matchOldVersions(mods, newMeta, newFileName) {
  const id = String((newMeta && newMeta.id) || '').toLowerCase();
  const stem = stripVersion(String(newFileName || '').replace(MOD_FILE_RE, ''));
  const out = [];
  for (const m of (mods || [])) {
    if (!m.enabled || m.fileName === newFileName) continue;
    if (id && String(m.id || '').toLowerCase() === id) { out.push(m.fileName); continue; }
    if (!id && stem && stripVersion(String(m.fileName).replace(MOD_FILE_RE, '')) === stem) out.push(m.fileName);
  }
  return out;
}

// ---------------------------------------------------------------- IO

/** 扫描 mods 目录，返回两态模组 + 统计 + 冲突提示。 */
function listMods(modsDir) {
  const missing = !fs.existsSync(modsDir);
  let names = [];
  if (!missing) { try { names = fs.readdirSync(modsDir); } catch { names = []; } }
  const mods = [];
  for (const n of names) {
    const s = stateOf(n);
    if (!s) continue;
    const abs = path.join(modsDir, n);
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile()) continue;
    let meta = {};
    try { meta = modUpdater.readModMeta(abs); } catch { /* 坏 jar 也要能显示和管理 */ }
    mods.push({
      fileName: n,
      name: meta.name || n.replace(MOD_FILE_RE, ''),
      id: meta.id || '',
      version: meta.version || '',
      loader: meta.loader || '',
      mcVersion: meta.mcVersion || '',
      sha1: meta.sha1 || '',
      size: st.size,
      sizeText: fmtSize(st.size),
      mtime: st.mtimeMs || 0,
      enabled: s.enabled,
      suffix: s.suffix,
      enabledName: s.base,
    });
  }
  mods.sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.fileName.localeCompare(b.fileName));
  const enabled = mods.filter((m) => m.enabled).length;
  const loaders = {};
  for (const m of mods) { const k = m.loader || 'unknown'; loaders[k] = (loaders[k] || 0) + 1; }
  return {
    ok: true, modsDir, missing, mods,
    conflicts: findConflicts(mods),
    summary: {
      total: mods.length,
      enabled,
      disabled: mods.length - enabled,
      size: mods.reduce((n, m) => n + m.size, 0),
      sizeText: fmtSize(mods.reduce((n, m) => n + m.size, 0)),
      loaders,
    },
  };
}

/** 启用 / 禁用：只做 rename，不改动 jar 内容。 */
function setEnabled(modsDir, fileName, enabled) {
  const src = safeJoin(modsDir, fileName);
  if (!fs.existsSync(src)) throw new Error('找不到模组文件：' + fileName);
  const s = stateOf(fileName);
  const targetName = enabled ? s.base : s.base + OFF_SUFFIX;
  if (targetName === fileName) return { ok: true, fileName, enabled: !!enabled };
  const dest = safeJoin(modsDir, targetName);
  if (fs.existsSync(dest)) throw new Error('目标文件已存在，无法切换状态：' + targetName);
  fs.renameSync(src, dest);
  return { ok: true, fileName: targetName, enabled: !!enabled };
}

function removeMod(modsDir, fileName) {
  const p = safeJoin(modsDir, fileName);
  if (!fs.existsSync(p)) throw new Error('找不到模组文件：' + fileName);
  fs.rmSync(p, { force: true });
  return { ok: true, fileName };
}

/** 批量启用 / 禁用 / 删除，单项失败不中断。 */
function batch(modsDir, fileNames, action) {
  const results = [];
  for (const n of (Array.isArray(fileNames) ? fileNames : [])) {
    try {
      let r;
      if (action === 'enable') r = setEnabled(modsDir, n, true);
      else if (action === 'disable') r = setEnabled(modsDir, n, false);
      else if (action === 'delete') r = removeMod(modsDir, n);
      else throw new Error('未知的批量操作：' + action);
      results.push({ fileName: n, ok: true, ...r });
    } catch (e) { results.push({ fileName: n, ok: false, error: e.message }); }
  }
  return { ok: results.every((r) => r.ok), results, done: results.filter((r) => r.ok).length };
}

/**
 * 导入本地 jar。disableOld=true 时自动找出同 ID 的启用态旧版并禁用（离线版「一键更新并禁用旧版」）。
 * 同名文件默认改用 -1 / -2 后缀，避免覆盖；overwrite=true 才覆盖。
 */
function addMod(modsDir, srcFile, opts) {
  const o = opts || {};
  if (!srcFile || !fs.existsSync(srcFile)) throw new Error('找不到要导入的文件');
  const raw = path.basename(String(srcFile));
  if (!/\.jar$/i.test(raw)) throw new Error('只支持 .jar 模组文件');
  fs.mkdirSync(modsDir, { recursive: true });
  let destName = raw;
  if (fs.existsSync(path.join(modsDir, destName))) {
    if (o.overwrite) fs.rmSync(path.join(modsDir, destName), { force: true });
    else {
      const stem = raw.slice(0, -4);
      let i = 1;
      while (fs.existsSync(path.join(modsDir, stem + '-' + i + '.jar'))) i++;
      destName = stem + '-' + i + '.jar';
    }
  }
  const dest = safeJoin(modsDir, destName);
  fs.copyFileSync(srcFile, dest);
  const disabledOld = [];
  if (o.disableOld) {
    let meta = {};
    try { meta = modUpdater.readModMeta(dest); } catch { }
    const olds = matchOldVersions(listMods(modsDir).mods, meta, destName);
    for (const name of olds) {
      try { setEnabled(modsDir, name, false); disabledOld.push(name); } catch { }
    }
  }
  return { ok: true, fileName: destName, disabledOld };
}

/**
 * 一键更新并禁用旧版：下载新版 → 校验 → 禁用旧版 → 落位；任何一步失败都回滚。
 * downloader(url, tmpFile, sha1) 由主进程注入（便于离线单测）。
 */
async function updateDisableOld(modsDir, item, downloader) {
  const o = item || {};
  const oldName = o.fileName;
  const newName = o.fileNameNew || oldName;
  if (!stateOf(newName) || stateOf(newName).suffix) throw new Error('非法的新版本文件名');
  if (!o.downloadUrl) throw new Error('缺少下载地址');
  if (typeof downloader !== 'function') throw new Error('缺少下载器');
  fs.mkdirSync(modsDir, { recursive: true });
  const tmp = path.join(modsDir, '.ncl-up-' + process.pid + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '.part');
  const disabled = [];
  let moved = false;
  try {
    await downloader(o.downloadUrl, tmp, o.sha1New);
    if (!fs.existsSync(tmp)) throw new Error('新版本下载失败');
    if (o.sha1New && sha1File(tmp).toLowerCase() !== String(o.sha1New).toLowerCase()) {
      throw new Error('新版本 SHA1 校验不通过，已放弃更新');
    }
    let meta = {};
    try { meta = modUpdater.readModMeta(tmp); } catch { }
    const list = listMods(modsDir).mods;
    const olds = new Set(matchOldVersions(list, meta, newName));
    if (oldName && stateOf(oldName) && oldName !== newName) olds.add(oldName);
    for (const name of olds) {
      const target = list.find((m) => m.fileName === name);
      if (!target || !target.enabled) continue;
      const r = setEnabled(modsDir, name, false);
      disabled.push({ from: name, to: r.fileName });
    }
    let destName = newName;
    if (fs.existsSync(path.join(modsDir, destName))) {
      const stem = newName.slice(0, -4);
      let i = 1;
      while (fs.existsSync(path.join(modsDir, stem + '-' + i + '.jar'))) i++;
      destName = stem + '-' + i + '.jar';
    }
    const dest = safeJoin(modsDir, destName);
    fs.renameSync(tmp, dest);
    moved = true;
    return { ok: true, fileName: destName, newVersion: o.newVersion || '', disabledOld: disabled };
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true }); } catch { }
    if (!moved) {
      for (const d of disabled.reverse()) {
        try { if (fs.existsSync(path.join(modsDir, d.to))) setEnabled(modsDir, d.to, true); } catch { }
      }
    }
    return { ok: false, error: e.message, disabledOld: [] };
  }
}

function openFolder(modsDir) {
  fs.mkdirSync(modsDir, { recursive: true });
  return { ok: true, path: modsDir };
}

module.exports = {
  OFF_SUFFIX, LEGACY_OFF_SUFFIX, MOD_FILE_RE,
  stateOf, enabledName, disabledName, safeJoin, sha1File, fmtSize,
  findConflicts, stripVersion, matchOldVersions,
  listMods, setEnabled, removeMod, batch, addMod, updateDisableOld, openFolder,
};
