/**
 * game-roots.js — 多游戏目录管理（V1.0.15）
 *
 * NCL 已有 instance（实例）机制，每个实例一个独立 gameRoot。
 * PCL/HMCL 的"多游戏目录"是记住多个 .minecraft 路径随时切换。
 * 本模块把两者融合：把实例 + 外部目录统一管理成"目录簿"，可登记任意目录、
 * 打别名、查看每个目录的版本/模组数量，切换时仍走现有 applyGameRoot。
 *
 * 纯逻辑：所有文件系统访问通过 deps.fs 注入，便于测试；不改现有 instance 数据。
 */

/** 跨平台把路径变成可比较的 key（Windows 盘符大小写、斜杠统一） */
function pathKey(p) {
  return String(p || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/** 规范化目录簿条目 */
function normalizeEntry(input) {
  const o = input && typeof input === 'object' ? input : {};
  const dir = String(o.dir || o.path || '').trim();
  if (!dir) return null;
  return {
    id: String(o.id || ('root-' + pathKey(dir).replace(/[^a-z0-9]+/g, '-').slice(0, 32))),
    dir,
    alias: String(o.alias || '').slice(0, 40),
    kind: o.kind === 'external' ? 'external' : 'instance',
    addedAt: Number(o.addedAt) || Date.now(),
    lastUsedAt: Number(o.lastUsedAt) || 0,
  };
}

/** 去重：同一路径只保留一条，后来的覆盖别名/时间 */
function dedupe(entries) {
  const map = new Map();
  for (const raw of Array.isArray(entries) ? entries : []) {
    const e = normalizeEntry(raw);
    if (!e) continue;
    const k = pathKey(e.dir);
    const prev = map.get(k);
    if (!prev || (e.lastUsedAt || 0) >= (prev.lastUsedAt || 0)) map.set(k, e);
  }
  return Array.from(map.values());
}

/** 登记一个目录；已存在则更新别名并返回 exists=true */
function upsert(entries, dir, alias, kind) {
  const list = dedupe(entries);
  const e = normalizeEntry({ dir, alias, kind, addedAt: Date.now() });
  if (!e) return { list, changed: false, error: '目录不能为空' };
  const k = pathKey(e.dir);
  const idx = list.findIndex((x) => pathKey(x.dir) === k);
  if (idx >= 0) {
    const old = list[idx];
    const merged = { ...old, alias: e.alias || old.alias, lastUsedAt: Date.now() };
    list[idx] = merged;
    return { list, changed: true, exists: true, entry: merged };
  }
  list.push(e);
  return { list, changed: true, exists: false, entry: e };
}

/** 移除目录（按 id） */
function remove(entries, id) {
  const list = dedupe(entries);
  const next = list.filter((x) => x.id !== id);
  return { list: next, changed: next.length !== list.length };
}

/** 标记某目录为刚使用过 */
function touch(entries, id) {
  const now = Date.now();
  const list = (Array.isArray(entries) ? entries : []).map((x) =>
    x && x.id === id ? { ...x, lastUsedAt: now } : x
  );
  return dedupe(list);
}

/** 按最近使用排序 */
function sortRecent(entries) {
  return dedupe(entries).sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
}

/**
 * 查看目录概况：统计 versions/ 下的版本数、mods/ 下的 .jar 数。
 * deps: { readdir(dir):string[], exists(dir):boolean }
 */
function describe(entry, deps) {
  const e = normalizeEntry(entry);
  if (!e) return null;
  const readdir = deps && typeof deps.readdir === 'function' ? deps.readdir : () => [];
  const exists = deps && typeof deps.exists === 'function' ? deps.exists : () => true;
  let versions = 0;
  let mods = 0;
  try {
    if (exists(e.dir)) {
      try {
        versions = readdir(require('path').join(e.dir, 'versions')).filter((n) => /\.json$/.test(n)).length;
      } catch (_) { versions = 0; }
      try {
        mods = readdir(require('path').join(e.dir, 'mods')).filter((n) => /\.jar$/i.test(n)).length;
      } catch (_) { mods = 0; }
    }
  } catch (_) { /* 目录不可读时返回 0，不抛错 */ }
  return { ...e, exists: exists(e.dir), versions, mods };
}

module.exports = {
  pathKey,
  normalizeEntry,
  dedupe,
  upsert,
  remove,
  touch,
  sortRecent,
  describe,
};
