'use strict';
/**
 * 实例模板导入导出（1.12.8）—— 把一整套 mods / config / 启动设置打包成 .ncltemplate。
 *
 * 设计要点：
 *  - 模板是一个 zip，根目录固定 manifest.json；其余条目一律相对路径，禁止路径穿越
 *  - 导入时先校验全部条目，任一非法即整体拒绝，不做半途写入
 *  - 纯逻辑（清单/校验/合并计划）与文件 IO 分离，便于单测
 */
const path = require('path');

const TEMPLATE_VERSION = 1;
const MANIFEST_NAME = 'manifest.json';

const INCLUDE_GROUPS = [
  { id: 'mods', label: '模组（mods/）', dir: 'mods', patterns: [/\.jar$/i] },
  { id: 'config', label: '模组配置（config/）', dir: 'config' },
  { id: 'resourcepacks', label: '资源包（resourcepacks/）', dir: 'resourcepacks' },
  { id: 'shaderpacks', label: '光影包（shaderpacks/）', dir: 'shaderpacks' },
  { id: 'options', label: '游戏设置（options.txt）', files: ['options.txt', 'servers.dat', 'hotbar.nbt'] },
  { id: 'launch', label: '启动设置（隔离参数）', settings: true },
];

/** 是否合法的模板内相对路径。 */
function isSafeEntry(name) {
  if (!name || typeof name !== 'string') return false;
  if (name === MANIFEST_NAME) return true;
  if (name.startsWith('/') || name.startsWith('\\')) return false;
  if (/^[A-Za-z]:[\\/]/.test(name)) return false;      // Windows 绝对路径
  if (name.includes('\0')) return false;
  const norm = name.replace(/\\/g, '/');
  const parts = norm.split('/');
  if (parts.some((p) => p === '..' || p === '')) return false;
  return !path.isAbsolute(norm);
}

/** 构造清单（纯函数）。 */
function buildManifest(opts) {
  const o = opts || {};
  return {
    format: 'ncl-instance-template',
    templateVersion: TEMPLATE_VERSION,
    name: String(o.name || '未命名模板').slice(0, 80),
    createdAt: o.createdAt || Date.now(),
    launcherVersion: o.launcherVersion || '',
    versionId: o.versionId || '',
    mcVersion: o.mcVersion || '',
    includes: Array.isArray(o.includes) ? o.includes.slice() : [],
    files: Array.isArray(o.files) ? o.files.filter(isSafeEntry) : [],
    settings: o.settings || null,
    note: String(o.note || '').slice(0, 500),
  };
}

/** 校验并解析清单（纯函数，返回 { ok, manifest, error }）。 */
function parseManifest(raw) {
  let m = raw;
  if (typeof raw === 'string') { try { m = JSON.parse(raw); } catch { return { ok: false, error: '清单不是合法 JSON' }; } }
  if (!m || typeof m !== 'object') return { ok: false, error: '清单为空' };
  if (m.format !== 'ncl-instance-template') return { ok: false, error: '不是 NCL 实例模板' };
  if (Number(m.templateVersion) > TEMPLATE_VERSION) return { ok: false, error: `模板版本 ${m.templateVersion} 高于当前支持的 ${TEMPLATE_VERSION}` };
  const files = Array.isArray(m.files) ? m.files : [];
  const bad = files.filter((f) => !isSafeEntry(f));
  if (bad.length) return { ok: false, error: `清单含非法路径（${bad.slice(0, 3).join(', ')}）` };
  return {
    ok: true,
    manifest: {
      format: m.format, templateVersion: Number(m.templateVersion) || 1,
      name: String(m.name || '导入的模板').slice(0, 80),
      createdAt: Number(m.createdAt) || 0,
      versionId: String(m.versionId || ''), mcVersion: String(m.mcVersion || ''),
      includes: Array.isArray(m.includes) ? m.includes : [],
      files: files.filter((f) => f !== MANIFEST_NAME),
      settings: m.settings && typeof m.settings === 'object' ? m.settings : null,
      note: String(m.note || ''),
    },
  };
}

/**
 * 生成导入合并计划（纯函数）。
 * @param {Array} entries 模板内条目名
 * @param {Set} existing 目标目录已有相对路径
 * @param {string} strategy 'skip' | 'overwrite'
 */
function mergePlan(entries, existing, strategy) {
  const ex = existing instanceof Set ? existing : new Set(existing || []);
  const mode = strategy === 'overwrite' ? 'overwrite' : 'skip';
  const out = [];
  for (const name of entries) {
    if (!isSafeEntry(name) || name === MANIFEST_NAME) { out.push({ name, action: 'reject', reason: '非法路径' }); continue; }
    if (ex.has(name)) out.push({ name, action: mode === 'skip' ? 'skip' : 'overwrite', reason: '目标已存在' });
    else out.push({ name, action: 'copy' });
  }
  const cnt = (a) => out.filter((x) => x.action === a).length;
  return {
    items: out,
    summary: { total: out.length, copy: cnt('copy'), skip: cnt('skip'), overwrite: cnt('overwrite'), reject: cnt('reject') },
    safe: cnt('reject') === 0,
  };
}

/** 把 settings 里的敏感/本机路径字段剔除，避免导入别人机器上的绝对路径。 */
function sanitizeSettings(s) {
  if (!s || typeof s !== 'object') return null;
  const out = JSON.parse(JSON.stringify(s));
  const strip = (obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      if (/^(javaPath|gameRoot|gameRootPrev|background|backgroundName|apiKey|baseUrl)$/i.test(k)) delete obj[k];
      else if (typeof obj[k] === 'object') strip(obj[k]);
    }
  };
  strip(out);
  return out;
}

/** 模板文件名（去掉非法字符）。 */
function templateFileName(name) {
  const base = String(name || 'template').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  return base + '.ncltemplate';
}

module.exports = {
  TEMPLATE_VERSION, MANIFEST_NAME, INCLUDE_GROUPS,
  isSafeEntry, buildManifest, parseManifest, mergePlan, sanitizeSettings, templateFileName,
};
