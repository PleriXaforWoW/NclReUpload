'use strict';
/**
 * 存档预设系统（1.12.10）。
 *
 * 把一组 NBT 改动（edits）存为「预设」，可套用到其它世界或新建世界，呼应实例模板。
 * 设计要点：
 *  - 预设是纯 JSON，存于 <gameDir>/ncl-presets/*.nclpreset；文件名做安全过滤
 *  - 预设只描述「改什么」（path/op/value/type），不绑定具体文件；scope 标注适用文件类型
 *  - 纯逻辑（构造/解析/预览/描述）与 IO（列/存/删）分离，便于单测
 *  - 复用 nbt-editor 的 applyEdits / diffDocs / T，避免重复 NBT 语义
 */
const fs = require('fs');
const path = require('path');

const PRESET_VERSION = 1;
const DIR_NAME = 'ncl-presets';
const EXT = '.nclpreset';
const SCOPES = ['level', 'player', 'any'];

/** 预设文件名：过滤非法字符，限制长度。 */
function presetFileName(name) {
  const base = String(name || 'preset').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60).trim();
  return (base || 'preset') + EXT;
}

function validateEdits(edits) {
  if (!Array.isArray(edits)) return { ok: false, error: 'edits 必须数组' };
  for (const e of edits) {
    if (!e || typeof e !== 'object') return { ok: false, error: 'edits 含非法项' };
    if (!['set', 'add', 'delete', 'rename'].includes(e.op)) return { ok: false, error: '未知 op：' + e.op };
    if (!Array.isArray(e.path) || !e.path.length) return { ok: false, error: 'path 非法' };
    if (e.op === 'add' && (!e.key || !/^[A-Za-z0-9_.\-]+$/.test(String(e.key)))) return { ok: false, error: 'add 需要合法 key' };
    if (e.op === 'rename' && (!e.newKey || !/^[A-Za-z0-9_.\-]+$/.test(String(e.newKey)))) return { ok: false, error: 'rename 需要合法 newKey' };
  }
  return { ok: true };
}

/** 构造预设（纯函数）。 */
function buildPreset(opts) {
  const o = opts || {};
  const ev = validateEdits(o.edits);
  if (!ev.ok) throw new Error(ev.error);
  const scope = SCOPES.includes(o.scope) ? o.scope : 'any';
  return {
    format: 'ncl-save-preset',
    presetVersion: PRESET_VERSION,
    name: String(o.name || '未命名预设').slice(0, 80),
    scope,
    createdAt: o.createdAt || Date.now(),
    launcherVersion: o.launcherVersion || '',
    note: String(o.note || '').slice(0, 500),
    edits: (o.edits || []).map((e) => ({
      path: e.path, op: e.op,
      ...(e.value !== undefined ? { value: e.value } : {}),
      ...(e.key !== undefined ? { key: e.key } : {}),
      ...(e.newKey !== undefined ? { newKey: e.newKey } : {}),
      ...(e.type !== undefined ? { type: e.type } : {}),
    })),
  };
}

/** 校验并解析预设（纯函数）。 */
function parsePreset(raw) {
  let m = raw;
  if (typeof raw === 'string') { try { m = JSON.parse(raw); } catch { return { ok: false, error: '预设不是合法 JSON' }; } }
  if (!m || typeof m !== 'object') return { ok: false, error: '预设为空' };
  if (m.format !== 'ncl-save-preset') return { ok: false, error: '不是 NCL 存档预设' };
  if (Number(m.presetVersion) > PRESET_VERSION) return { ok: false, error: `预设版本 ${m.presetVersion} 高于当前支持的 ${PRESET_VERSION}` };
  const ev = validateEdits(m.edits);
  if (!ev.ok) return { ok: false, error: ev.error };
  return {
    ok: true,
    preset: {
      format: 'ncl-save-preset', presetVersion: Number(m.presetVersion) || 1,
      name: String(m.name || '导入的预设').slice(0, 80),
      scope: SCOPES.includes(m.scope) ? m.scope : 'any',
      createdAt: Number(m.createdAt) || 0,
      launcherVersion: String(m.launcherVersion || ''),
      note: String(m.note || ''),
      edits: (m.edits || []).filter((e) => e && e.path && e.op),
    },
  };
}

/** 把一次改动描述为人类可读的简短文案。 */
function describeEdit(e) {
  const p = (e.path || []).join('.');
  if (e.op === 'set') return `改 ${p} → ${e.value}`;
  if (e.op === 'add') return `新增 ${p}.${e.key}`;
  if (e.op === 'delete') return `删除 ${p}`;
  if (e.op === 'rename') return `重命名 ${p} → ${e.newKey}`;
  return `${e.op} ${p}`;
}

/**
 * 预览应用预设后的结果（纯函数，不写盘）。
 * @param doc 当前文档
 * @param edits 预设的 edits
 * @returns { doc, changes, diff }
 */
function applyPreview(nbtEditor, doc, edits) {
  const applied = nbtEditor.applyEdits(doc, edits);
  return {
    doc: applied.doc,
    changes: applied.changes,
    diff: nbtEditor.diffDocs(doc, applied.doc),
  };
}

// ---------------------------------------------------------------- IO
function presetsDir(gameDir) { return path.join(gameDir, DIR_NAME); }

function listPresets(gameDir) {
  const root = presetsDir(gameDir);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root)
    .filter((n) => n.endsWith(EXT))
    .map((n) => {
      try {
        const raw = fs.readFileSync(path.join(root, n), 'utf8');
        const r = parsePreset(raw);
        if (!r.ok) return { file: n, name: n, error: r.error };
        const p = r.preset;
        return { file: n, name: p.name, scope: p.scope, note: p.note, editCount: p.edits.length, edits: p.edits, createdAt: p.createdAt, error: null };
      } catch (e) { return { file: n, name: n, error: e.message }; }
    })
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function savePreset(gameDir, preset) {
  const root = presetsDir(gameDir);
  fs.mkdirSync(root, { recursive: true });
  const file = presetFileName(preset.name);
  fs.writeFileSync(path.join(root, file), JSON.stringify(preset, null, 2), 'utf8');
  return { ok: true, file };
}

function loadPreset(gameDir, file) {
  if (!file || /[\/\\]/.test(file) || file.includes('..')) throw new Error('预设名非法');
  const fp = path.join(presetsDir(gameDir), path.basename(file));
  if (!fp.startsWith(path.resolve(presetsDir(gameDir)) + path.sep)) throw new Error('预设名非法');
  const r = parsePreset(fs.readFileSync(fp, 'utf8'));
  if (!r.ok) throw new Error(r.error);
  return r.preset;
}

function deletePreset(gameDir, file) {
  if (!file || /[\/\\]/.test(file) || file.includes('..')) throw new Error('预设名非法');
  const fp = path.join(presetsDir(gameDir), path.basename(file));
  if (!fp.startsWith(path.resolve(presetsDir(gameDir)) + path.sep)) throw new Error('预设名非法');
  if (!fs.existsSync(fp)) return { ok: false, error: '预设不存在' };
  fs.unlinkSync(fp);
  return { ok: true };
}

module.exports = {
  PRESET_VERSION, DIR_NAME, EXT, SCOPES,
  presetFileName, validateEdits, buildPreset, parsePreset, describeEdit, applyPreview,
  presetsDir, listPresets, savePreset, loadPreset, deletePreset,
};
