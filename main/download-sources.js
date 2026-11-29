'use strict';
/**
 * 扩展下载源（1.12.8）—— 表驱动 + 纯函数归一化，本模块不发网络请求。
 *
 * 三个新增来源：
 *   mrmirror  Modrinth 内容库镜像（MCIM 公益镜像）：与官方 v2 API 完全同构，
 *             搜索 / 详情 / 安装链路全部复用 modrinthSearch / modrinthProject，只换基址。
 *   ftb       FTB 整合包目录（CreeperHost 公开 API）：搜索返回包 id，再批量取详情。
 *   polymart  Polymart 资源目录（公开 v1 API）：搜索与详情。
 *
 * FTB / Polymart 只做「搜索 + 详情」，不直链安装：这两家没有稳定的免鉴权
 * 文件直链，界面会引导到官网下载后用「导入本地文件」装入，不做名不副实的假安装。
 */

const SOURCES = [
  {
    id: 'mrmirror', label: 'MR 镜像站',
    title: 'Modrinth 内容库镜像（MCIM 公益镜像，国内加速，支持搜索 / 详情 / 安装）',
    note: 'MR 镜像站：与 Modrinth 官方完全同构，免 API Key、国内加速，可直接安装',
    base: 'https://mod.mcimirror.top/modrinth/v2',
    categories: ['mod', 'modpack', 'datapack', 'resourcepack', 'shader'],
    installable: true, webOnly: false, engine: 'modrinth',
  },
  {
    id: 'ftb', label: 'FTB 整合包',
    title: 'FTB 整合包目录（CreeperHost 公开 API）',
    note: 'FTB 整合包：搜索与详情来自公开目录，下载请在官网获取后用「导入本地文件」装入',
    base: 'https://api.modpacks.ch/public',
    categories: ['modpack'],
    installable: false, webOnly: true, engine: 'ftb',
  },
  {
    id: 'polymart', label: 'Polymart',
    title: 'Polymart 资源目录（公开 v1 API）',
    note: 'Polymart：第三方资源目录，搜索与详情可用，下载请在站点获取后用「导入本地文件」装入',
    base: 'https://api.polymart.org/v1',
    categories: ['mod', 'resourcepack', 'datapack', 'shader'],
    installable: false, webOnly: true, engine: 'polymart',
  },
];

function sourceById(id) { return SOURCES.find((s) => s.id === id) || null; }
function isExtraSource(id) { return !!sourceById(id); }
function supportsCategory(sourceId, category) {
  const s = sourceById(sourceId);
  return !!s && s.categories.includes(category);
}
/** 该来源是否只做展示、不直链安装。 */
function isWebOnly(sourceId) { const s = sourceById(sourceId); return !!(s && s.webOnly); }
/** 取该来源的 Modrinth 兼容 API 基址（用于镜像源替换）。 */
function modrinthBase(sourceId) {
  const s = sourceById(sourceId);
  return (s && s.engine === 'modrinth') ? s.base : 'https://api.modrinth.com/v2';
}

// ---------------------------------------------------------------- FTB

/** 热门 / 搜索接口返回的包 id 列表归一化（含 CF 映射，仅取自家 packs）。 */
function ftbIds(json) {
  const j = json || {};
  const packs = Array.isArray(j.packs) ? j.packs : [];
  return packs
    .filter((x) => x !== null && x !== undefined && x !== '' && x !== false)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
}

/** FTB 搜索地址：有关键词走 search，否则走热门安装榜。 */
function ftbSearchUrl(query, limit = 24) {
  const base = sourceById('ftb').base;
  const q = String(query || '').trim();
  return q
    ? `${base}/modpack/search/${Math.min(Math.max(limit, 1), 50)}?term=${encodeURIComponent(q)}`
    : `${base}/modpack/popular/installs/${Math.min(Math.max(limit, 1), 50)}`;
}
function ftbDetailUrl(id) { return `${sourceById('ftb').base}/modpack/${encodeURIComponent(id)}`; }

function ftbArt(pack, type) {
  const arts = Array.isArray(pack.art) ? pack.art : [];
  const hit = arts.find((a) => a.type === type) || arts[0];
  return hit && hit.url ? hit.url : '';
}

function ftbVersions(pack) {
  const vs = Array.isArray(pack.versions) ? pack.versions : [];
  return vs.map((v) => {
    const targets = Array.isArray(v.targets) ? v.targets : [];
    const mc = targets.find((t) => t.type === 'game' || t.name === 'minecraft');
    const loader = targets.find((t) => t.type === 'modloader');
    return {
      id: String(v.id ?? v.creeperhostVersionId ?? ''),
      number: String(v.name || v.id || ''),
      name: String(v.name || v.id || ''),
      date: v.updated ? new Date(Number(v.updated) * 1000).toISOString() : '',
      gameVersions: mc && mc.version ? [String(mc.version)] : [],
      loaders: loader && loader.name ? [String(loader.name)] : [],
      url: '', fileName: '', sha1: '', size: 0,
      versionType: String(v.type || 'release'),
    };
  });
}

/** FTB 单包详情 → 统一列表项 / 详情对象。 */
function normalizeFtbDetail(pack, id, category) {
  const p = pack || {};
  const packId = Number(id ?? p.id ?? 0);
  const tags = (Array.isArray(p.tags) ? p.tags : []).map((t) => (typeof t === 'string' ? t : t.name)).filter(Boolean);
  const authors = (Array.isArray(p.authors) ? p.authors : []).map((a) => (typeof a === 'string' ? a : a.name)).filter(Boolean);
  const versions = ftbVersions(p);
  const sorted = [...versions].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  const links = Array.isArray(p.links) ? p.links : [];
  const site = links.find((l) => l.type === 'website') || links.find((l) => /feed-the-beast|ftb/i.test(String(l.link || '')));
  const url = (site && site.link) || `https://www.feed-the-beast.com/modpacks/${packId}`;
  return {
    id: String(packId), source: 'ftb', category: category || 'modpack',
    title: String(p.name || `整合包 ${packId}`),
    summary: String(p.synopsis || p.description || '').slice(0, 240),
    icon: ftbArt(p, 'square'), author: authors.join(', ') || 'FTB',
    downloads: Number(p.installs || p.plays || 0), tags: tags.slice(0, 8),
    versions, latest: sorted[sorted.length - 1] || null, oldest: sorted[0] || null,
    gameVersions: [...new Set(versions.flatMap((v) => v.gameVersions))].slice(-12),
    loaders: [...new Set(versions.flatMap((v) => v.loaders))],
    updated: p.updated ? new Date(Number(p.updated) * 1000).toISOString() : '',
    url, webOnly: true, installable: false,
    webHint: '请在官网下载整合包文件，再用下载页「导入本地文件」装入；本目录不提供免鉴权直链。',
  };
}

/** FTB 批量详情 → 统一列表项数组。 */
function normalizeFtbSearch(details, query) {
  const list = Array.isArray(details) ? details : [];
  const q = String(query || '').trim().toLowerCase();
  let items = list.map((d) => normalizeFtbDetail(d.pack, d.id, 'modpack'));
  if (q) items = items.filter((x) => (x.title + ' ' + x.summary).toLowerCase().includes(q));
  return items.map((x) => ({
    id: x.id, source: 'ftb', title: x.title, summary: x.summary, icon: x.icon,
    author: x.author, downloads: x.downloads, tags: x.tags,
    versions: x.versions.slice(-3).map((v) => v.number), updated: x.updated,
    url: x.url, webOnly: true,
  }));
}

// ---------------------------------------------------------------- Polymart

function polymartSearchUrl(query) {
  const q = String(query || '').trim();
  return `${sourceById('polymart').base}/search?search=${encodeURIComponent(q)}`;
}
function polymartDetailUrl(id) {
  return `${sourceById('polymart').base}/getResourceInfo?resource_id=${encodeURIComponent(id)}`;
}

function polymartOwner(v) {
  if (!v) return '';
  return typeof v === 'string' ? v : (v.name || v.username || '');
}

/** Polymart 搜索结果 → 统一列表项。 */
function normalizePolymartSearch(json, category) {
  const resp = (json && json.response) || {};
  const list = Array.isArray(resp.result) ? resp.result : [];
  return list.map((r) => ({
    id: String(r.id ?? ''), source: 'polymart', category,
    title: String(r.title || `资源 ${r.id ?? ''}`),
    summary: String(r.subtitle || '').slice(0, 240),
    icon: String(r.thumbnailURL || r.headerURL || ''),
    author: polymartOwner(r.owner) || 'Polymart',
    downloads: Number(r.downloads || 0),
    tags: String(r.supportedMinecraftVersions || '').split(/[,\s]+/).filter(Boolean).slice(0, 6),
    versions: [], updated: r.lastUpdateTime ? new Date(Number(r.lastUpdateTime) * 1000).toISOString() : '',
    url: String(r.url || `https://polymart.org/resource/${r.id ?? ''}`).split('?')[0],
    webOnly: true, price: String(r.price || '0.00'),
  })).filter((x) => x.id);
}

/** Polymart 详情 → 统一详情对象（无版本直链）。 */
function normalizePolymartDetail(json, id, category) {
  const resp = (json && json.response) || {};
  const r = resp.resource || {};
  const base = normalizePolymartSearch({ response: { result: [r] } }, category)[0] || {};
  return {
    ...base,
    id: String(id ?? r.id ?? base.id ?? ''),
    source: 'polymart',
    title: String(r.title || base.title || `资源 ${id}`),
    summary: String(r.subtitle || base.summary || ''),
    versions: [], latest: null, oldest: null,
    gameVersions: String(r.supportedMinecraftVersions || '').split(/[,\s]+/).filter(Boolean),
    loaders: [], webOnly: true, installable: false,
    webHint: '这是第三方资源目录：请在站点获取文件后，用下载页「导入本地文件」装入；免费资源可直接下载，付费资源需先购买。',
  };
}

// ---------------------------------------------------------------- 源清单（供 UI / IPC）

function catalog() {
  return SOURCES.map((s) => ({
    id: s.id, label: s.label, title: s.title, note: s.note,
    categories: s.categories.slice(), installable: s.installable, webOnly: s.webOnly,
  }));
}

module.exports = {
  SOURCES, sourceById, isExtraSource, supportsCategory, isWebOnly, modrinthBase, catalog,
  ftbIds, ftbSearchUrl, ftbDetailUrl, ftbArt, ftbVersions, normalizeFtbDetail, normalizeFtbSearch,
  polymartSearchUrl, polymartDetailUrl, polymartOwner, normalizePolymartSearch, normalizePolymartDetail,
};
