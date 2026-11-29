'use strict';

// 游戏配置（options.txt）可视化编辑模块。
// 纯逻辑：所有文件读写由 main.js 通过 deps 注入，便于独立测试。
// 支持解析 Minecraft options.txt 的 key:value 结构，提供分组视图、
// 类型化读取、安全改写与差异预览，避免直接改文件时破坏未知配置项。

// 已知配置项定义表：id -> { group, type, label, values, min, max, def }
// 只列出 NCL 界面会展示和编辑的项；文件里的其它项原样保留。
const SCHEMA = {
  // ---- 视频 ----
  renderDistance: { group: 'video', type: 'int', label: '渲染距离', min: 2, max: 32, def: 12, unit: '区块' },
  simulationDistance: { group: 'video', type: 'int', label: '模拟距离', min: 5, max: 32, def: 12, unit: '区块' },
  graphicsMode: { group: 'video', type: 'enum', label: '画面模式', values: ['fast', 'fancy', 'balanced'], def: 'fancy' },
  fancyGraphics: { group: 'video', type: 'bool', label: '精细画面', def: true },
  ao: { group: 'video', type: 'enum', label: '环境光遮蔽', values: ['off', 'low', 'high'], def: 'high' },
  smoothLighting: { group: 'video', type: 'enum', label: '平滑光照', values: ['off', 'low', 'high'], def: 'high' },
  maxFps: { group: 'video', type: 'int', label: '帧率上限', min: 10, max: 360, def: 120, unit: 'FPS' },
  fullscreen: { group: 'video', type: 'bool', label: '全屏', def: false },
  vsync: { group: 'video', type: 'bool', label: '垂直同步', def: false },
  guiScale: { group: 'video', type: 'int', label: '界面缩放', min: 0, max: 4, def: 0 },
  brightness: { group: 'video', type: 'float', label: '亮度', min: 0, max: 1, def: 0.5 },
  fov: { group: 'video', type: 'int', label: '视野', min: 30, max: 110, def: 70, unit: '°' },
  viewBobbing: { group: 'video', type: 'bool', label: '视角摇晃', def: true },
  clouds: { group: 'video', type: 'bool', label: '云', def: true },
  weather: { group: 'video', type: 'bool', label: '天气', def: true },
  particles: { group: 'video', type: 'enum', label: '粒子效果', values: ['minimal', 'decreased', 'all'], def: 'all' },
  // ---- 音频 ----
  soundCategory_master: { group: 'audio', type: 'float', label: '主音量', min: 0, max: 1, def: 1 },
  soundCategory_music: { group: 'audio', type: 'float', label: '音乐', min: 0, max: 1, def: 1 },
  soundCategory_records: { group: 'audio', type: 'float', label: '唱片', min: 0, max: 1, def: 1 },
  soundCategory_weather: { group: 'audio', type: 'float', label: '天气', min: 0, max: 1, def: 1 },
  soundCategory_blocks: { group: 'audio', type: 'float', label: '方块', min: 0, max: 1, def: 1 },
  soundCategory_mobs: { group: 'audio', type: 'float', label: '生物', min: 0, max: 1, def: 1 },
  soundCategory_ambient: { group: 'audio', type: 'float', label: '环境', min: 0, max: 1, def: 1 },
  soundCategory_voice: { group: 'audio', type: 'float', label: '语音', min: 0, max: 1, def: 1 },
  // ---- 控制 ----
  mouseSensitivity: { group: 'control', type: 'float', label: '鼠标灵敏度', min: 0, max: 1, def: 0.5 },
  invertYMouse: { group: 'control', type: 'bool', label: '反转 Y 轴', def: false },
  rawInput: { group: 'control', type: 'bool', label: '原始输入', def: false },
  toggleCrouch: { group: 'control', type: 'bool', label: '切换潜行', def: false },
  toggleSprint: { group: 'control', type: 'bool', label: '切换疾跑', def: false },
  // ---- 游戏 ----
  difficulty: { group: 'gameplay', type: 'enum', label: '难度', values: ['peaceful', 'easy', 'normal', 'hard'], def: 'normal' },
  overrideWidth: { group: 'gameplay', type: 'int', label: '窗口宽度', min: 0, max: 3840, def: 0 },
  overrideHeight: { group: 'gameplay', type: 'int', label: '窗口高度', min: 0, max: 2160, def: 0 },
  resourcePacks: { group: 'gameplay', type: 'list', label: '资源包', def: '[]' },
  lang: { group: 'gameplay', type: 'enum', label: '语言', values: ['zh_cn', 'en_us', 'zh_tw', 'ja_jp'], def: 'zh_cn' },
};

const GROUPS = {
  video: '视频', audio: '音频', control: '控制', gameplay: '游戏',
};

function coerce(def, raw) {
  if (!def) return raw;
  if (def.type === 'bool') return raw === true || raw === 'true' || raw === '1';
  if (def.type === 'int') {
    const n = parseInt(String(raw), 10);
    if (!Number.isFinite(n)) return def.def;
    if (def.min != null && n < def.min) return def.min;
    if (def.max != null && n > def.max) return def.max;
    return n;
  }
  if (def.type === 'float') {
    const n = parseFloat(String(raw));
    if (!Number.isFinite(n)) return def.def;
    if (def.min != null && n < def.min) return def.min;
    if (def.max != null && n > def.max) return def.max;
    return Math.round(n * 1000) / 1000;
  }
  if (def.type === 'enum') return def.values.indexOf(String(raw)) >= 0 ? String(raw) : def.def;
  return String(raw);
}

// 解析 options.txt 文本 -> { map: {key: 原始字符串}, known: {...}, unknown: {...} }
function parse(text) {
  const map = Object.create(null);
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    if (!line || line.charAt(0) === '#') continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim();
    if (!key) continue;
    map[key] = line.slice(i + 1).trim();
  }
  const known = Object.create(null);
  const unknown = Object.create(null);
  for (const key of Object.keys(map)) {
    if (SCHEMA[key]) known[key] = coerce(SCHEMA[key], map[key]);
    else unknown[key] = map[key];
  }
  return { map, known, unknown };
}

// 生成分组视图，供 UI 渲染控件
function view(text) {
  const parsed = parse(text);
  const groups = [];
  for (const gid of Object.keys(GROUPS)) {
    const items = [];
    for (const key of Object.keys(SCHEMA)) {
      const def = SCHEMA[key];
      if (def.group !== gid) continue;
      items.push({
        id: key, label: def.label, type: def.type,
        value: parsed.known[key] != null ? parsed.known[key] : def.def,
        min: def.min, max: def.max, unit: def.unit, values: def.values,
      });
    }
    groups.push({ id: gid, label: GROUPS[gid], items });
  }
  return { groups, unknownCount: Object.keys(parsed.unknown).length, rawKeys: Object.keys(parsed.map).length };
}

// 应用一组改动，返回新的 options.txt 文本。未知项原样保留，改动项更新，缺失项按默认补写。
function apply(text, changes) {
  const parsed = parse(text);
  const out = [];
  const handled = new Set();
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const i = line.indexOf(':');
    if (!line || line.charAt(0) === '#' || i < 0) { out.push(line); continue; }
    const key = line.slice(0, i).trim();
    if (handled.has(key)) continue;
    handled.add(key);
    let val = parsed.map[key];
    if (changes && Object.prototype.hasOwnProperty.call(changes, key) && SCHEMA[key]) {
      val = String(coerce(SCHEMA[key], changes[key]));
    }
    out.push(`${key}:${val}`);
  }
  // 追加新增的已知项
  if (changes) {
    for (const key of Object.keys(changes)) {
      if (!SCHEMA[key] || handled.has(key)) continue;
      out.push(`${key}:${String(coerce(SCHEMA[key], changes[key]))}`);
      handled.add(key);
    }
  }
  // 去掉末尾多余空行，保留一个换行
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n') + '\n';
}

// 生成差异预览：只列出实际变化的项
function diff(text, changes) {
  const parsed = parse(text);
  const rows = [];
  if (!changes) return rows;
  for (const key of Object.keys(changes)) {
    if (!SCHEMA[key]) continue;
    const before = parsed.known[key] != null ? parsed.known[key] : SCHEMA[key].def;
    const after = coerce(SCHEMA[key], changes[key]);
    if (String(before) !== String(after)) {
      rows.push({ id: key, label: SCHEMA[key].label, before: String(before), after: String(after) });
    }
  }
  return rows;
}

// 一键优化方案：按用途生成一组改动
function preset(name, currentText) {
  const parsed = parse(currentText);
  const presets = {
    performance: {
      renderDistance: 8, simulationDistance: 8, graphicsMode: 'fast',
      ao: 'off', smoothLighting: 'low', particles: 'decreased',
      clouds: false, maxFps: 120, viewBobbing: false,
    },
    balanced: {
      renderDistance: 12, simulationDistance: 12, graphicsMode: 'fancy',
      ao: 'high', smoothLighting: 'high', particles: 'all',
      clouds: true, maxFps: 120, viewBobbing: true,
    },
    quality: {
      renderDistance: 24, simulationDistance: 16, graphicsMode: 'fancy',
      ao: 'high', smoothLighting: 'high', particles: 'all',
      clouds: true, maxFps: 60, viewBobbing: true,
    },
  };
  const p = presets[name];
  if (!p) return { ok: false, error: '未知方案', available: Object.keys(presets) };
  return { ok: true, changes: p, diff: diff(currentText, p), applied: apply(currentText, p) };
}

module.exports = { SCHEMA, GROUPS, coerce, parse, view, apply, diff, preset };
