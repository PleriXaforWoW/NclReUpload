/**
 * version-fav.js — 版本收藏与智能归类（V1.0.15）
 *
 * PCL 有"版本分类 + 收藏夹"，NCL 原本只有线性列表。
 * 本模块提供：收藏/取消、按 MC 版本与加载器智能分组、关键词搜索、最近使用。
 * 纯逻辑，不依赖任何文件 IO；收藏数据由渲染层存进 settings 的一个字段。
 */

/** 判断是否快照版 */
function isSnapshot(v) {
  const id = String((v && (v.id || v.mc || v.version)) || '').toLowerCase();
  return /snapshot|\d{2}w\d{2}[a-z]?|pre\d|rc\d/.test(id) || (v && v.type === 'snapshot');
}

/** 从版本项里推断加载器类型 */
function loaderOf(v) {
  if (!v) return null;
  if (v.loader) return String(v.loader).toLowerCase();
  const id = String(v.id || '').toLowerCase();
  for (const k of ['fabric', 'forge', 'neoforge', 'quilt', 'liteloader', 'optifine']) {
    if (id.includes(k)) return k;
  }
  return null;
}

/** 提取基础 MC 版本号：取版本串里最后一个 x.y[.z]，跳过加载器自身的版本 */
function mcOf(v) {
  if (!v) return '';
  if (v.mc) return String(v.mc);
  const id = String(v.id || '');
  const all = id.match(/\d+\.\d+(?:\.\d+)?/g);
  if (!all || !all.length) return '';
  // fabric-loader-0.16.9-1.20.1 -> 1.20.1；forge-47.2.0-1.20.1 -> 1.20.1
  // 快照如 24w10a 无 x.y，走不到这里
  return all[all.length - 1];
}

/** 智能分组：收藏 / 正式版 / 快照 / 加载器 / 其他 */
function classify(list) {
  const groups = { favorite: [], release: [], snapshot: [], loader: [], other: [] };
  const favs = new Set();
  for (const v of Array.isArray(list) ? list : []) {
    if (v && v.favorite) favs.add(v.id || v.mc || v.version);
  }
  for (const v of Array.isArray(list) ? list : []) {
    if (!v) continue;
    const id = v.id || v.mc || v.version;
    if (favs.has(id)) { groups.favorite.push(v); continue; }
    if (loaderOf(v)) { groups.loader.push(v); continue; }
    if (isSnapshot(v)) { groups.snapshot.push(v); continue; }
    if (v.type === 'release' || /^\d+\.\d+/.test(String(id))) { groups.release.push(v); continue; }
    groups.other.push(v);
  }
  return groups;
}

/** 收藏/取消：返回新列表 + 新收藏数（收藏字段直接写在项上，便于持久化） */
function toggle(list, id) {
  let changed = false;
  let favorite = false;
  const next = (Array.isArray(list) ? list : []).map((v) => {
    if (!v || (v.id || v.mc || v.version) !== id) return v;
    changed = true;
    favorite = !v.favorite;
    return { ...v, favorite };
  });
  const count = next.filter((v) => v && v.favorite).length;
  return { list: next, changed, favorite, count };
}

/** 关键词搜索（匹配 id / 加载器 / MC 版本），大小写不敏感 */
function search(list, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return Array.isArray(list) ? list.slice() : [];
  return (Array.isArray(list) ? list : []).filter((v) => {
    const hay = [v && v.id, v && v.mc, loaderOf(v), v && v.type].join(' ').toLowerCase();
    return hay.includes(q);
  });
}

/** 按 MC 版本聚合：1.20.1 下的所有加载器版本归在一起 */
function groupByMc(list) {
  const map = new Map();
  for (const v of Array.isArray(list) ? list : []) {
    const mc = mcOf(v) || '其他';
    if (!map.has(mc)) map.set(mc, []);
    map.get(mc).push(v);
  }
  const cmp = (a, b) => {
    const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const d = (pb[i] || 0) - (pa[i] || 0);
      if (d) return d;
    }
    return 0;
  };
  return Array.from(map.entries())
    .sort((a, b) => (a[0] === '其他' ? 1 : b[0] === '其他' ? -1 : cmp(a[0], b[0])))
    .map(([mc, versions]) => ({ mc, versions }));
}

module.exports = {
  isSnapshot,
  loaderOf,
  mcOf,
  classify,
  toggle,
  search,
  groupByMc,
};
