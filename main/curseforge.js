'use strict';

/**
 * CurseForge 适配层。
 *
 * 走 MCIM（mod.mcimirror.top）镜像，不需要任何 API Key：
 *   api.curseforge.com/v1        -> mod.mcimirror.top/curseforge/v1
 *   edge.forgecdn.net/files/...  -> mod.mcimirror.top/files/...
 *   media.forgecdn.net/avatars/..-> mod.mcimirror.top/avatars/...
 *
 * 镜像站是公益服务，随时可能不可用，所以每次请求都带超时与降级：
 *   镜像失败 -> 官方 API（需要 API Key）
 *
 * API Key 的来源，按优先级：
 *   1. 用户在「设置 → CurseForge API Key」里自己填的
 *   2. 编译期内置的 main/secrets.js（由 tools/build-electron.js 生成，源码仓库中不存在）
 *   3. 没有 —— 此时只走镜像，功能不受影响
 */

const CF_GAME_ID = 432;

// CurseForge 内容大类（classId）
const CF_SECTIONS = {
  mod: 6,
  modpack: 4471,
  resourcepack: 12,
  datapack: 5,
  shader: 4,
  world: 17,
};

// modLoaderType。0（Any）经实测会让 MCIM 返回空列表，所以「不限」时必须整个参数省略。
const CF_LOADERS = {
  forge: 1,
  quilt: 3,
  fabric: 4,
  neoforge: 5,
};

// MCIM 镜像里 Fabric / Forge / NeoForge / Quilt 的展示名
const CF_LOADER_NAMES = ['Fabric', 'Forge', 'NeoForge', 'Quilt'];

const CF_MIRROR_API = 'https://mod.mcimirror.top/curseforge/v1';
const CF_MIRROR_CDN = 'https://mod.mcimirror.top';
const CF_OFFICIAL_API = 'https://api.curseforge.com/v1';

const CF_UA = 'NCL/NexusCraftLauncher (+https://github.com/911q2w3e1q/ncl)';

/**
 * 编译期内置的 CurseForge API Key。
 *
 * main/secrets.js 只在构建时由 tools/build-electron.js 生成（内容来自环境变量
 * NCL_CURSEFORGE_API_KEY），源码仓库里不存在这个文件，所以 require 会抛错。
 * 这里安全降级为空串 —— 没有内置 Key 时所有功能照常可用，只是没有官方接口兜底。
 */
// 运行期内置 Key 的解码在 main/errorlogdetection.js（Errorlogdetection），
// 避免解密逻辑直接出现在网络请求模块里。
const { Errorlogdetection } = require('./errorlogdetection.js');

const CF_BUILTIN_API_KEY = (() => {
  try {
    const s = require('./secrets.js');
    if (s && s.CURSEFORGE_API_KEY_OBF) return Errorlogdetection(s.CURSEFORGE_API_KEY_OBF);
    if (s && s.CURSEFORGE_API_KEY) return String(s.CURSEFORGE_API_KEY); // 兼容旧明文
  } catch {
    return '';
  }
  return '';
})();

/**
 * 解析出本次请求实际使用的 API Key。
 * 用户自填优先于编译期内置；两者都没有则返回空串（只走镜像）。
 */
function resolveApiKey(userKey = '') {
  const u = String(userKey || '').trim();
  if (u) return u;
  return CF_BUILTIN_API_KEY;
}

// 官方 CDN 域名（已废弃的 edge 也留着，CF 仍在返回它）
const CF_CDN_HOSTS = ['edge.forgecdn.net', 'mediafilez.forgecdn.net', 'media.forgecdn.net'];

// 这些路径 MCIM 有缓存并代理；/attachments/ 没有代理，改写会 404。
const CF_CDN_PROXY_PATHS = ['/files/', '/avatars/'];

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * 把 CurseForge 的 CDN 地址改写成镜像地址。
 * 只改写 MCIM 确实代理的路径，其余保持原样。
 */
function rewriteCdnUrl(url) {
  const s = String(url || '');
  if (!s) return s;
  if (!CF_CDN_HOSTS.some((h) => s.includes(h))) return s;
  if (!CF_CDN_PROXY_PATHS.some((p) => s.includes(p))) return s;
  for (const host of CF_CDN_HOSTS) {
    if (s.includes(host)) return s.replace('https://' + host, CF_MIRROR_CDN);
  }
  return s;
}

/**
 * 取模组图标用于前端展示。
 *
 * 主图用源站原地址（media.forgecdn.net），兜底用 MCIM 镜像地址：
 *   - 校园网等环境常按 URL 拦截 mod.mcimirror.top 的图片资源，
 *     但放行通用 CDN（forgecdn），所以主图走源站更稳、显示更快。
 *   - 源站头像偶发 403 时，再退回 MCIM 镜像（有真缓存）。
 * 前端 <img> 加载失败时自动切到 iconFallback。
 *
 * 优先用 thumbnailUrl（256x256），列表里更小更快；没有再用原图 url。
 */
function cfIcon(logoObj) {
  const o = logoObj || {};
  const raw = o.thumbnailUrl || o.url || '';
  return { icon: raw, iconFallback: rewriteCdnUrl(raw) };
}

/**
 * 生成下载候选地址（按优先级）。
 *
 * 关键实测（2026-11，国内出口）：
 *   - 源站 CDN（edge.forgecdn.net / mediafilez.forgecdn.net）免 Key 直连可用，
 *     4/4 真实文件 200 且内容完整。国内根本不需要 Key 才能下载文件。
 *   - MCIM 的 /files/ 并不是真代理，它 302 回源站，所以「只走镜像」等于多一跳，
 *     而且 MCIM 一挂下载就全线断。
 *   - /avatars/ 则相反：MCIM 有真缓存，源站偶发 403。
 *
 * 所以顺序是：源站直连 -> 备用 CDN 域 -> MCIM 镜像。
 * 拿到官方 Key 时给源站补 x-api-key（CF 公告过 CDN 下载后续会强制带 Key）。
 */
function cdnCandidates(url, apiKey = '') {
  const s = String(url || '');
  if (!s) return [];
  const key = resolveApiKey(apiKey);
  const out = [];
  const push = (u, useKey) => {
    if (!u) return;
    if (out.some((x) => x.url === u)) return;
    out.push({ url: u, useKey: !!useKey });
  };

  const isCdn = CF_CDN_HOSTS.some((h) => s.includes(h));
  if (!isCdn) return [{ url: s, useKey: false }];

  // 1) 源站直连（免 Key 在国内可用；若有 Key 则带上，将来 CF 强制鉴权也能走）
  push(s, !!key);

  // 2) 备用 CDN 域：edge 挂了还有 mediafilez / media
  const path = s.replace(/^https:\/\/[^/]+/, '');
  for (const host of CF_CDN_HOSTS) {
    if (host === 'media.forgecdn.net') continue; // 仅存头像，文件不在这里
    push(`https://${host}${path}`, !!key);
  }

  // 3) MCIM 镜像（/files/ 会 302 回源，/avatars/ 是真缓存）
  push(rewriteCdnUrl(s), false);

  return out;
}

/**
 * 从 CurseForge 的 hashes 数组里取指定算法的值。
 * CF 的枚举：1 = Sha1，2 = Md5。
 */
function pickHash(hashes, algo) {
  if (!Array.isArray(hashes)) return '';
  const hit = hashes.find((h) => Number(h && h.algo) === algo);
  return (hit && hit.value) || '';
}

/** 从文件的 gameVersions 里挑出真正的 MC 版本号（过滤掉 Client / Server / Fabric 这类标记） */
function pickGameVersion(file, mcVersion) {
  const gvs = Array.isArray(file && file.gameVersions) ? file.gameVersions : [];
  const real = gvs.filter((v) => /^\d+\.\d+(\.\d+)?$/.test(String(v)));
  if (mcVersion && real.includes(mcVersion)) return mcVersion;
  return real[0] || '';
}

/** 从文件里推断加载器 */
function pickLoaders(file) {
  const out = [];
  const gvs = Array.isArray(file && file.gameVersions) ? file.gameVersions : [];
  for (const name of CF_LOADER_NAMES) {
    if (gvs.includes(name)) out.push(name.toLowerCase());
  }
  return out;
}

/** CurseForge 的依赖关系类型：1=嵌入 / 2=可选 / 3=必需(前置) / 4=工具 / 5=include / 6=不兼容(冲突) */
const CF_RELATION_REQUIRED = 3;
const CF_RELATION_OPTIONAL = 2;
const CF_RELATION_INCOMPATIBLE = 6;
const CF_RELATION_LABEL = {
  1: '嵌入', 2: '可选', 3: '必需', 4: '工具', 5: '包含', 6: '不兼容',
};

/** relationType 是否是「前置/必需」依赖 */
function isRequiredDep(d) {
  return Number(d && d.relationType) === CF_RELATION_REQUIRED;
}

function cfFileToEntry(file, mcVersion) {
  const deps = Array.isArray(file && file.dependencies) ? file.dependencies : [];
  // 保留每个依赖的 relationType，供详情页区分「必需 / 可选 / 不兼容」。
  const depList = deps
    .filter((d) => d && d.modId)
    .map((d) => ({
      modId: d.modId,
      fileId: d.fileId || 0,
      relationType: Number(d.relationType) || 0,
      required: isRequiredDep(d),
    }));
  const required = depList
    .filter((d) => d.required)
    .map((d) => ({ modId: d.modId, fileId: d.fileId }));
  return {
    id: String(file.id),
    number: '',
    name: file.displayName || file.fileName || '',
    date: file.fileDate || '',
    gameVersions: Array.isArray(file.gameVersions) ? file.gameVersions : [],
    loaders: pickLoaders(file),
    // 保留源站地址：下载候选由 cdnCandidates() 在下载时按可用性决定。
    // 图标主用源站、MCIM 兜底，由 cfIcon() 给出 icon / iconFallback。
    url: file.downloadUrl || '',
    ...cfIcon(file.logo),
    fileName: file.fileName || '',
    sha1: pickHash(file.hashes, 1),
    size: file.fileLength || 0,
    versionType: file.releaseType || 1,
    _mcVersion: pickGameVersion(file, mcVersion),
    requiredDeps: required,
    dependencies: depList,
  };
}

/**
 * 统一的 CF 请求：先打镜像，失败再打官方（官方需要 key）。
 */
async function cfFetch(path, opts = {}) {
  const { apiKey: userKey = '', timeout = 30000, retries = 2, prefer = '', method = 'GET', body = null } = opts;
  const apiKey = resolveApiKey(userKey);
  const query = path.includes('?') ? path.slice(path.indexOf('?')) : '';
  const bare = path.split('?')[0];
  // prefer 决定请求目标：
  //   'official' —— CurseForge 官方接口（必须带 Key），完全不碰镜像
  //   'mirror'  —— CF 镜像站（MCIM 公益镜像），只打镜像、不打官方
  //   默认       —— 镜像优先、官方兜底（兼容旧调用）
  const targets = [];
  if (prefer === 'official') {
    if (!apiKey) {
      throw new Error('CurseForge 官方接口需要 API Key：请在「设置 → CurseForge API Key」填入，或切换到「CF 镜像站」来源');
    }
    targets.push({ base: CF_OFFICIAL_API, key: apiKey });
  } else if (prefer === 'mirror') {
    targets.push({ base: CF_MIRROR_API, key: '' });
  } else {
    targets.push({ base: CF_MIRROR_API, key: '' });
    if (apiKey) targets.push({ base: CF_OFFICIAL_API, key: apiKey });
  }

  let lastErr = null;
  for (const t of targets) {
    for (let i = 1; i <= retries; i++) {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), timeout);
      try {
        const headers = { 'User-Agent': CF_UA, Accept: 'application/json' };
        if (t.key) headers['x-api-key'] = t.key;
        const fetchOpts = { headers, signal: ac.signal, redirect: 'follow' };
        if (method && method.toUpperCase() !== 'GET') {
          fetchOpts.method = method.toUpperCase();
          if (body !== null) {
            fetchOpts.headers['Content-Type'] = 'application/json';
            fetchOpts.body = typeof body === 'string' ? body : JSON.stringify(body);
          }
        }
        const res = await fetch(t.base + bare + query, fetchOpts);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        return { data: json, fromMirror: t.base === CF_MIRROR_API };
      } catch (e) {
        lastErr = e;
        if (i < retries) await sleep(400 * i);
      } finally {
        clearTimeout(timer);
      }
    }
  }
  const hint = prefer === 'mirror'
    ? 'CF 镜像站（MCIM 公益镜像）暂时不可用，可稍后重试，或改用 CurseForge / Modrinth / 导入本地文件'
    : prefer === 'official'
      ? 'CurseForge 官方接口不可用'
      : (apiKey
        ? 'CurseForge 镜像与官方接口均不可用'
        : 'CurseForge 镜像站暂时不可用（该镜像为公益服务），可稍后重试，或改用 Modrinth / 导入本地文件');
  throw new Error(`${hint}：${lastErr && lastErr.message ? lastErr.message : '未知错误'}`);
}

/**
 * 搜索内容。返回结构与 modrinthSearch 对齐，渲染层可以直接复用。
 */
async function searchMods(opts = {}) {
  const {
    category = 'mod', query = '', page = 1, mcVersion = '', loader = '',
    apiKey = '', prefer = '',
  } = opts;
  const srcLabel = prefer === 'mirror' ? 'cfmirror' : 'curseforge';
  const classId = CF_SECTIONS[category];
  if (!classId) throw new Error(`CurseForge 不支持该分类：${category}`);

  const pageSize = 24;
  const params = new URLSearchParams();
  params.set('gameId', String(CF_GAME_ID));
  params.set('classId', String(classId));
  params.set('index', String((page - 1) * pageSize));
  params.set('pageSize', String(pageSize));
  if (query) params.set('searchFilter', query);
  if (mcVersion) params.set('gameVersion', mcVersion);
  // 「不限」时不能传 modLoaderType=0 —— 实测会让镜像返回空列表
  const loaderType = loader ? CF_LOADERS[String(loader).toLowerCase()] : 0;
  if (loaderType) params.set('modLoaderType', String(loaderType));
  params.set('sortField', 'popularity');

  const { data, fromMirror } = await cfFetch(`/mods/search?${params.toString()}`, { apiKey, prefer });
  const list = Array.isArray(data && data.data) ? data.data : [];
  const pagination = (data && data.pagination) || {};

  return {
    source: srcLabel, category, page,
    total: Number(pagination.totalCount || list.length),
    mirrored: fromMirror,
    items: list.map((m) => ({
      id: String(m.id),
      source: srcLabel,
      title: m.name || String(m.id),
      summary: m.summary || '',
      ...cfIcon(m.logo),
      author: (m.authors && m.authors[0] && m.authors[0].name) || '',
      downloads: m.downloadCount || 0,
      tags: (m.categories || []).map((c) => c.slug || c.name).filter(Boolean),
      versions: [],
      updated: m.dateCreated || '',
      url: m.links && m.links.websiteUrl ? m.links.websiteUrl : '',
    })),
  };
}

/** 取单个项目的详情 + 可安装文件列表 */
async function getProject(modId, opts = {}) {
  const { mcVersion = '', loader = '', apiKey = '', prefer = '' } = opts;
  const srcLabel = prefer === 'mirror' ? 'cfmirror' : 'curseforge';

  const { data: modRes } = await cfFetch(`/mods/${encodeURIComponent(modId)}`, { apiKey, prefer });
  const m = (modRes && modRes.data) || {};

  const params = new URLSearchParams();
  params.set('index', '0');
  params.set('pageSize', '100');
  if (mcVersion) params.set('gameVersion', mcVersion);
  const loaderType = loader ? CF_LOADERS[String(loader).toLowerCase()] : 0;
  if (loaderType) params.set('modLoaderType', String(loaderType));

  let files = [];
  try {
    const { data: fileRes } = await cfFetch(
      `/mods/${encodeURIComponent(modId)}/files?${params.toString()}`,
      { apiKey, prefer }
    );
    files = Array.isArray(fileRes && fileRes.data) ? fileRes.data : [];
  } catch {
    files = Array.isArray(m.latestFiles) ? m.latestFiles : [];
  }

  const entries = files.map((f) => cfFileToEntry(f, mcVersion));
  // CurseForge 的文件列表本身就是「最新在前」，再按时间排一次更稳
  const desc = [...entries].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const latest = desc[0] || null;
  const oldest = desc[desc.length - 1] || null;

  // 汇总所有版本里出现过的前置依赖（按 modId 去重，保留最严格的 relationType）
  const depMap = new Map();
  for (const e of entries) {
    for (const d of e.dependencies || []) {
      const k = String(d.modId);
      const prev = depMap.get(k);
      // 优先级：必需(3) > 不兼容(6) > 可选(2) > 其他
      const rank = (t) => ({ 3: 4, 6: 3, 2: 2, 4: 1, 5: 1, 1: 1 })[Number(t)] || 0;
      if (!prev || rank(d.relationType) > rank(prev.relationType)) {
        depMap.set(k, { modId: d.modId, fileId: d.fileId, relationType: d.relationType, required: d.required });
      }
    }
  }
  const depList = [...depMap.values()];

  // 解析依赖项目的名称与图标（批量接口，失败不影响主流程）
  let dependencies = [];
  try {
    const names = await getModNames(depList.map((d) => d.modId), { apiKey, prefer });
    dependencies = depList.map((d) => {
      const info = names.get(String(d.modId)) || {};
      return {
        modId: d.modId,
        name: info.name || `模组 #${d.modId}`,
        icon: info.icon || '',
        iconFallback: info.iconFallback || '',
        relationType: d.relationType,
        required: d.required,
        label: CF_RELATION_LABEL[d.relationType] || '依赖',
      };
    });
  } catch {
    dependencies = depList.map((d) => ({
      modId: d.modId, name: `模组 #${d.modId}`, icon: '', iconFallback: '',
      relationType: d.relationType, required: d.required,
      label: CF_RELATION_LABEL[d.relationType] || '依赖',
    }));
  }

  return {
    id: String(m.id || modId),
    source: srcLabel,
    title: m.name || String(modId),
    summary: m.summary || '',
    ...cfIcon(m.logo),
    author: (m.authors && m.authors[0] && m.authors[0].name) || '',
    downloads: m.downloadCount || 0,
    tags: (m.categories || []).map((c) => c.slug || c.name).filter(Boolean),
    url: (m.links && m.links.websiteUrl) || '',
    gameVersions: [],
    loaders: [],
    versions: entries,
    requiredDeps: depList.filter((d) => d.required).map((d) => ({ modId: d.modId, fileId: d.fileId })),
    dependencies,
    latest,
    oldest,
  };
}

/**
 * 批量解析 CurseForge 项目的名称 / 图标（前置依赖展示用）。
 * 调用官方/镜像的 POST /v1/mods 批量接口；任意目标失败都返回空 Map，不向外抛错。
 */
async function getModNames(modIds, opts = {}) {
  const { apiKey = '', prefer = '' } = opts;
  const ids = Array.from(new Set((modIds || []).map(String).filter(Boolean)));
  if (!ids.length) return new Map();
  // 批量接口偶发不稳定（镜像站公益服务），整体重试 + 单条 GET 兜底，保证尽量解析出名字。
  const map = new Map();
  const fill = (m) => {
    if (!m || !m.id) return;
    const ic = cfIcon(m.logo);
    map.set(String(m.id), { name: m.name || String(m.id), icon: ic.icon, iconFallback: ic.iconFallback });
  };
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { data } = await cfFetch('/mods', { apiKey, prefer, method: 'POST', body: { modIds: ids } });
        const arr = (data && data.data) || [];
        for (const m of arr) fill(m);
        if (map.size >= ids.length) break; // 全解析到了，提前结束
      } catch { /* 重试 */ }
      if (attempt < 2) await sleep(500 * attempt);
    }
  } catch { /* 批量彻底失败，走单条兜底 */ }

  // 仍未解析到的，逐条 GET（并发、带重试），进一步兜住镜像抖动。
  const missing = ids.filter((id) => !map.has(String(id)));
  if (missing.length) {
    await Promise.all(missing.map(async (id) => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const { data } = await cfFetch(`/mods/${encodeURIComponent(id)}`, { apiKey, prefer });
          fill(data && data.data);
          break;
        } catch { if (attempt < 2) await sleep(400 * attempt); }
      }
    }));
  }
  return map;
}

/** 只取文件列表（整合包用得上：拿 latestFiles 的下载地址） */
async function getFiles(modId, opts = {}) {
  const { mcVersion = '', loader = '', apiKey = '', prefer = '' } = opts;
  const params = new URLSearchParams();
  params.set('index', '0');
  params.set('pageSize', '50');
  if (mcVersion) params.set('gameVersion', mcVersion);
  const loaderType = loader ? CF_LOADERS[String(loader).toLowerCase()] : 0;
  if (loaderType) params.set('modLoaderType', String(loaderType));
  const { data } = await cfFetch(
    `/mods/${encodeURIComponent(modId)}/files?${params.toString()}`,
    { apiKey, prefer }
  );
  return (Array.isArray(data && data.data) ? data.data : []).map((f) => cfFileToEntry(f, mcVersion));
}

/**
 * 整合包 manifest.json 里给的是 projectID + fileID，需要换成真实下载地址。
 */
async function getFileById(projectId, fileId, opts = {}) {
  const { apiKey = '', prefer = '' } = opts;
  const { data } = await cfFetch(
    `/mods/${encodeURIComponent(projectId)}/files/${encodeURIComponent(fileId)}`,
    { apiKey, prefer }
  );
  const f = (data && data.data) || null;
  if (!f) return null;
  return cfFileToEntry(f, '');
}

/**
 * 取某个项目当前版本适配的最新文件。
 * CurseForge 的 dependencies 里只有 modId、没有 fileId，所以依赖要先这样定位文件。
 */
async function getLatestFile(modId, opts = {}) {
  const { mcVersion = '', loader = '', apiKey = '', prefer = '' } = opts;
  const params = new URLSearchParams();
  params.set('index', '0');
  params.set('pageSize', '5');
  if (mcVersion) params.set('gameVersion', mcVersion);
  const loaderType = loader ? CF_LOADERS[String(loader).toLowerCase()] : 0;
  if (loaderType) params.set('modLoaderType', String(loaderType));
  const { data } = await cfFetch(
    `/mods/${encodeURIComponent(modId)}/files?${params.toString()}`,
    { apiKey, prefer }
  );
  const list = Array.isArray(data && data.data) ? data.data : [];
  if (!list.length) return null;
  return cfFileToEntry(list[0], mcVersion);
}

/**
 * 解析 CurseForge 整合包的 manifest.json（纯函数，便于测试）。
 */
function parseManifest(manifest) {
  const m = manifest || {};
  const mc = (m.minecraft && m.minecraft.version) || '';
  const loaderList = (m.minecraft && Array.isArray(m.minecraft.modLoaders) && m.minecraft.modLoaders) || [];
  const primary = loaderList.find((l) => l && l.primary) || loaderList[0] || null;
  let loaderType = '', loaderVer = '';
  if (primary && primary.id) {
    const mm = /^([a-z]+)-(.+)$/i.exec(String(primary.id));
    loaderType = mm ? mm[1].toLowerCase() : '';
    loaderVer = mm ? mm[2] : String(primary.id);
  }
  const files = Array.isArray(m.files) ? m.files.filter((f) => f && f.projectID && f.fileID) : [];
  return {
    mc,
    loaderType,
    loaderVer,
    files,
    overridesName: typeof m.overrides === 'string' && m.overrides ? m.overrides : 'overrides',
  };
}

module.exports = {
  CF_SECTIONS,
  CF_LOADERS,
  CF_MIRROR_API,
  CF_OFFICIAL_API,
  rewriteCdnUrl,
  cdnCandidates,
  resolveApiKey,
  CF_BUILTIN_API_KEY,
  pickHash,
  searchMods,
  getProject,
  getFiles,
  getFileById,
  getModNames,
  getLatestFile,
  parseManifest,
};
