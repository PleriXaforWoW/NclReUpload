'use strict';
/**
 * 本地整合包一键导入（1.12.10）。
 *
 * 支持两种主流整合包格式：
 *   - CurseForge：根目录 manifest.json（minecraft.modLoaders + files[projectID/fileID] + overrides/）
 *   - Modrinth：   根目录 modrinth.index.json（dependencies + files[path/下载地址]）
 *
 * 本模块只做「识别 + 只读预览（scanZip）」这类纯逻辑 / 轻 IO，方便单测；
 * 真正的下载 / 安装编排在 main.js 的 installModpack / installCfFromDir 里复用既有能力。
 */
const AdmZip = require('adm-zip');

/**
 * 根据 zip 条目名判断整合包类型（纯函数）。
 * @returns {'curseforge'|'modrinth'|null}
 */
function detectType(entryNames) {
  const set = new Set(entryNames || []);
  if (set.has('modrinth.index.json')) return 'modrinth';
  if (set.has('manifest.json')) return 'curseforge';
  return null;
}

/** 统计 overrides 目录下的条目数（不含 overrides 自身），用于预览里展示「配置/资源文件数」。 */
function countOverrides(entryNames, overridesName) {
  const base = String(overridesName || 'overrides').replace(/\\/g, '/').replace(/\/+$/, '');
  const pre = base + '/';
  let n = 0;
  for (const e of (entryNames || [])) {
    const norm = e.replace(/\\/g, '/');
    if (norm === base || norm === pre) continue;
    if (norm.startsWith(pre)) n++;
  }
  return n;
}

/** 从 CurseForge manifest 抽取预览信息（纯函数）。 */
function normalizeCf(manifest, entryNames) {
  const m = manifest || {};
  const mc = (m.minecraft && m.minecraft.version) || '';
  const loaders = (m.minecraft && Array.isArray(m.minecraft.modLoaders) && m.minecraft.modLoaders) || [];
  const primary = loaders.find((l) => l && l.primary) || loaders[0] || null;
  let loaderType = '', loaderVer = '';
  if (primary && primary.id) {
    const mm = /^([a-z]+)-(.+)$/i.exec(String(primary.id));
    if (mm) { loaderType = mm[1].toLowerCase(); loaderVer = mm[2]; }
  }
  const files = Array.isArray(m.files) ? m.files.filter((f) => f && f.projectID && f.fileID) : [];
  const overridesName = typeof m.overrides === 'string' && m.overrides ? m.overrides : 'overrides';
  return {
    type: 'curseforge',
    name: String(m.name || ''),
    mc, loaderType, loaderVer,
    modCount: files.length,
    overrideCount: countOverrides(entryNames, overridesName),
  };
}

/** 从 Modrinth index 抽取预览信息（纯函数）。 */
function normalizeMr(index, entryNames) {
  const j = index || {};
  const deps = j.dependencies || {};
  const mc = deps.minecraft || '';
  let loaderType = '', loaderVer = '';
  for (const k of ['forge', 'fabric', 'quilt', 'neoforge']) {
    if (deps[k]) { loaderType = k; loaderVer = deps[k]; break; }
    if (deps[k + '-loader']) { loaderType = k; loaderVer = deps[k + '-loader']; break; }
  }
  const files = Array.isArray(j.files) ? j.files.filter((f) => f && f.path) : [];
  const overridesName = typeof j.overrides === 'string' && j.overrides ? j.overrides : 'overrides';
  return {
    type: 'modrinth',
    name: String(j.name || ''),
    mc, loaderType, loaderVer,
    modCount: files.length,
    overrideCount: countOverrides(entryNames, overridesName),
  };
}

/**
 * 只读扫描：识别整合包并产出预览信息（不写入游戏目录）。
 * @param {string} zipPath 本地整合包 .zip / .mrpack 路径
 * @returns {{ok:boolean, type?, name?, mc?, loaderType?, loaderVer?, modCount?, overrideCount?, error?}}
 */
function scanZip(zipPath) {
  let zip;
  try {
    zip = new AdmZip(zipPath);
  } catch (e) {
    return { ok: false, error: '无法读取压缩包：' + (e && e.message ? e.message : String(e)) };
  }
  const names = zip.getEntries().map((e) => e.entryName);
  const type = detectType(names);
  if (!type) {
    return { ok: false, error: '无法识别的整合包：需要 CurseForge 的 manifest.json 或 Modrinth 的 modrinth.index.json' };
  }
  try {
    if (type === 'curseforge') {
      const raw = zip.readAsText('manifest.json');
      return Object.assign({ ok: true }, normalizeCf(JSON.parse(raw), names));
    }
    const raw = zip.readAsText('modrinth.index.json');
    return Object.assign({ ok: true }, normalizeMr(JSON.parse(raw), names));
  } catch (e) {
    return { ok: false, error: '整合包清单解析失败：' + (e && e.message ? e.message : String(e)) };
  }
}

module.exports = {
  detectType, countOverrides, normalizeCf, normalizeMr, scanZip,
};
