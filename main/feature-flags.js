/**
 * feature-flags.js — 功能模块开关（V1.0.15）
 *
 * PCL 的卖点之一是"所有功能入口都能关掉"。NCL 原本导航固定。
 * 本模块管理一个功能开关表：哪些导航页/工具卡片显示、哪些隐藏。
 * 纯逻辑，开关状态由渲染层存进 settings；核心页（游戏/下载/设置）不可隐藏，防止把启动器锁死。
 */

/** 可控功能清单：id / 名称 / 是否允许隐藏 */
const FEATURES = [
  { id: 'game', label: '游戏', core: true },
  { id: 'download', label: '下载', core: true },
  { id: 'settings', label: '设置', core: true },
  { id: 'wiki', label: 'Wiki 整合', core: false },
  { id: 'online', label: '联机', core: false },
  { id: 'manage', label: '管理', core: false },
  { id: 'tools', label: '工具箱', core: false },
  { id: 'bgm', label: '背景音乐', core: false },
  { id: 'favorites', label: '版本收藏夹', core: false },
];

/** 默认全开 */
function defaults() {
  const o = {};
  for (const f of FEATURES) o[f.id] = true;
  return o;
}

/** 归一化：核心页强制开，未知项丢弃，缺失项补默认 */
function normalize(input) {
  const d = defaults();
  const o = input && typeof input === 'object' ? input : {};
  for (const f of FEATURES) {
    if (f.core) { d[f.id] = true; continue; }
    if (typeof o[f.id] === 'boolean') d[f.id] = o[f.id];
  }
  return d;
}

/** 设置单个开关；核心页拒绝关闭 */
function set(flags, id, value) {
  const f = FEATURES.find((x) => x.id === id);
  if (!f) return { flags: normalize(flags), changed: false, error: '未知功能：' + id };
  if (f.core && value === false) {
    return { flags: normalize(flags), changed: false, error: `『${f.label}』是核心页面，不能隐藏` };
  }
  const next = normalize(flags);
  next[id] = value === true;
  return { flags: next, changed: true };
}

/** 当前可见的导航 id 列表（按 FEATURES 顺序） */
function visibleNav(flags) {
  const f = normalize(flags);
  return FEATURES.filter((x) => x.id !== 'bgm' && x.id !== 'favorites' && f[x.id]).map((x) => x.id);
}

/** 是否启用某功能 */
function enabled(flags, id) {
  return normalize(flags)[id] !== false;
}

module.exports = { FEATURES, defaults, normalize, set, visibleNav, enabled };
