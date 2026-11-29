'use strict';

/**
 * 启动前的前置依赖自检。
 *
 * 设计原则：离线优先 + 联网判定跳过。
 *  - 检测本身完全离线：直接解析已安装 jar 里的元数据
 *    （fabric.mod.json / quilt.mod.json / mods.toml / neoforge.mods.toml / mcmod.info），
 *    拿到每个模组声明的前置依赖（depends / required），再比对已安装集合找出「缺失的必需前置」。
 *  - 联网只用于「是否在线」的轻量探测：离线或网不好时整个检查直接跳过，
 *    绝不阻塞、绝不让游戏启动变慢或失败。
 *
 * CurseForge / Modrinth 上的项目 ID 与本地 jar 内的 modid 没有稳定映射，
 * 所以这里只报 modid（Fabric/Forge 的 modid 通常已具可读性，如 malilib、litematica），
 * 并附上「是哪个模组需要它」，足够玩家去下载页补齐。
 */

const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

// 永远视为已满足的「环境提供项」：这些不是模组文件，但加载器/游戏本身会提供。
const ALWAYS_PROVIDED = new Set([
  'minecraft', 'java', 'fabricloader', 'neoforge', 'forge', 'quilt_loader',
  'mcp', 'mixin', 'fml', 'fmlcore', 'fmlearlydisplay', 'fabric', 'forge',
  'neoforge', 'clienttweaks', 'minecraft', 'minecraftforge', 'fmlloader',
]);

// 各元数据文件可能存放的相对路径（jar 内）。
const META_RELS = [
  { file: 'fabric.mod.json', kind: 'fabric' },
  { file: 'quilt.mod.json', kind: 'quilt' },
  { file: 'META-INF/mods.toml', kind: 'forge' },
  { file: 'META-INF/neoforge.mods.toml', kind: 'forge' },
  { file: 'mcmod.info', kind: 'mcmod' },
];

/**
 * 轻量联网探测：离线或网差时返回 false。
 * 用很短的超时被 abort，避免拖慢启动。
 */
async function isOnlineQuick() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 2500);
  try {
    const res = await fetch('https://mod.mcimirror.top/', { method: 'HEAD', signal: ctrl.signal });
    clearTimeout(timer);
    return res.ok || res.status < 500;
  } catch {
    clearTimeout(timer);
    return false;
  }
}

/** 收集目录下所有 .jar（含一层子目录，如 mods/fabric/）*/
function collectJars(modsDir, maxDepth = 3) {
  const out = [];
  if (!fs.existsSync(modsDir)) return out;
  const walk = (dir, depth) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < maxDepth) walk(p, depth + 1);
      } else if (e.isFile() && /\.jar$/i.test(e.name)) {
        out.push(p);
      }
    }
  };
  walk(modsDir, 0);
  return out;
}

/** 从单个 jar 里解析元数据，返回 { modId, name, depends:[{modId,range,required}] } 或 null */
function parseJar(jarPath) {
  let zip;
  try { zip = new AdmZip(jarPath); } catch { return null; }
  for (const rel of META_RELS) {
    const entry = zip.getEntry(rel.file);
    if (!entry) continue;
    let text;
    try { text = entry.getData().toString('utf8'); } catch { continue; }
    try {
      let info = null;
      if (rel.kind === 'fabric') info = parseFabric(text, jarPath);
      else if (rel.kind === 'quilt') info = parseQuilt(text, jarPath);
      else if (rel.kind === 'forge') info = parseForgeToml(text, jarPath);
      else if (rel.kind === 'mcmod') info = parseMcmodInfo(text, jarPath);
      // V1.0.3：保留来源加载器类型，供扫描时按加载器过滤，避免 fabric 模组报出 forge 专属前置。
      if (info) info.kind = rel.kind;
      if (info) return info;
    } catch { /* 解析失败则尝试下一个元数据文件 */ }
  }
  return null;
}

function parseFabric(text, jarPath) {
  const j = JSON.parse(text);
  const id = j.id || j.modid || '';
  if (!id) return null;
  const depends = collectRanges(j.depends);
  const required = depends.map(([modId, range]) => ({ modId, range, required: true }));
  // recommends/suggests 也算「建议前置」，但不算缺失告警的必需项
  return { modId: id, name: j.name || id, depends: required };
}

function parseQuilt(text, jarPath) {
  const j = JSON.parse(text);
  const loader = j.quilt_loader || {};
  const id = loader.id || '';
  if (!id) return null;
  const depends = collectRanges(loader.depends);
  const required = depends.map(([modId, range]) => ({ modId, range, required: true }));
  return { modId: id, name: loader.metadata && loader.metadata.name || id, depends: required };
}

function parseForgeToml(text, jarPath) {
  const { mods, deps } = parseModsToml(text);
  if (!mods.length) return null;
  // 一个 jar 可能含多个 mod；合并它们的 required 依赖
  const depends = [];
  for (const d of deps) {
    if (!d.modId) continue;
    const type = String(d.type || '').toLowerCase();
    const required = type !== 'optional' && type !== 'incompatible';
    depends.push({ modId: d.modId, range: d.versionRange || '', required });
  }
  const primary = mods[0];
  return {
    modId: primary.modId || '',
    name: primary.displayName || primary.modId || '',
    depends,
  };
}

function parseMcmodInfo(text, jarPath) {
  let arr;
  try { arr = JSON.parse(text); } catch { return null; }
  if (!Array.isArray(arr)) arr = [arr];
  const m = arr[0];
  if (!m || !m.modid) return null;
  const depends = [];
  const raw = m.dependencies || [];
  const list = Array.isArray(raw) ? raw : [raw];
  for (const d of list) {
    const modId = typeof d === 'string' ? d : (d.modid || d.id || '');
    if (modId && modId !== 'required-after') depends.push({ modId, range: '', required: true });
  }
  return { modId: m.modid, name: m.name || m.modid, depends };
}

/** 把 JSON 里的 depends/breaks 等对象拍平成 [modId, range] 数组 */
function collectRanges(obj) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).map(([k, v]) => [k, typeof v === 'string' ? v : (v && v.versionRange) || '*']);
}

/**
 * 极简 mods.toml 解析器（只覆盖 Forge/NeoForge 实际用到的子集）：
 *   [mods] / [[mods]]  -> 模组本身（modId / displayName）
 *   [[dependencies.X]] -> 该模组声明的依赖（modId / type / versionRange）
 */
function parseModsToml(text) {
  const mods = [];
  const deps = [];
  let cur = null;
  let curPath = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split('#')[0].trim();
    if (!line) continue;
    const arrM = /^\[\[(.+)\]\]$/.exec(line);
    const tblM = /^\[(.+)\]$/.exec(line);
    if (arrM || tblM) {
      curPath = (arrM ? arrM[1] : tblM[1]).trim();
      cur = {};
      if (curPath === 'mods') mods.push(cur);
      const depM = /^dependencies\.(.+)$/.exec(curPath);
      if (depM) { cur.ownerId = depM[1]; deps.push(cur); }
      continue;
    }
    const kv = /^([A-Za-z0-9_.\-]+)\s*=\s*(.+)$/.exec(line);
    if (kv && cur) cur[kv[1]] = tomlValue(kv[2]);
  }
  return { mods, deps };
}

function tomlValue(v) {
  v = v.trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1);
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

/**
 * 离线扫描：解析 modsDir 下所有 jar 的元数据，返回缺失的必需前置。
 * 不联网、不写日志，纯函数式供单测与外部调用。
 */
function scanMissingDeps(modsDir) {
  const jars = collectJars(modsDir);
  const present = new Set(ALWAYS_PROVIDED);
  const parsed = [];
  for (const jar of jars) {
    let info = null;
    try { info = parseJar(jar); } catch { /* 单个坏 jar 忽略 */ }
    if (info && info.modId) {
      present.add(info.modId);
      parsed.push(info);
    }
  }

  // 动态补全加载器提供的环境项
  for (const info of parsed) {
    if (/fabric|quilt/i.test(info.modId)) present.add('fabricloader');
    if (/forge|neoforge/i.test(info.modId)) { present.add('forge'); present.add('neoforge'); }
  }

  // V1.0.3：判断每个模组的生态，跨生态的"专属前置"视为误报忽略。
  // 例如 fabric 模组若声明依赖 forge 才有的前置（如 forge-only 库），不应报给 fabric 玩家。
  const ecosystemOf = (info) => {
    if (info.kind === 'fabric' || info.kind === 'quilt') return 'fabric';
    if (info.kind === 'forge' || info.kind === 'mcmod') return 'forge';
    if (/fabric|quilt/i.test(info.modId)) return 'fabric';
    if (/forge|neoforge/i.test(info.modId)) return 'forge';
    return '';
  };
  const FORGE_ONLY = /^(forge|neoforge|fml|fmlcore|fmlloader|forge-\w+|architectury-forge|catalogue|forgefication)$/i;
  const FABRIC_ONLY = /^(fabric|fabric-api|fabricloader|quilt|quilt_loader|modmenu|fabric-\w+)$/i;
  const crossEco = (depId, eco) => {
    if (!eco) return false;
    if (eco === 'fabric' && FORGE_ONLY.test(depId)) return true;
    if (eco === 'forge' && FABRIC_ONLY.test(depId)) return true;
    return false;
  };

  const missingMap = new Map();
  for (const info of parsed) {
    const eco = ecosystemOf(info);
    for (const dep of info.depends || []) {
      if (!dep.required) continue;
      const depId = String(dep.modId || '').trim();
      if (!depId || present.has(depId)) continue;
      // 生态互斥：fabric 模组不报 forge 专属前置，反之亦然。
      if (crossEco(depId, eco)) continue;
      if (!missingMap.has(depId)) missingMap.set(depId, { modId: depId, range: dep.range || '', requiredBy: [] });
      missingMap.get(depId).requiredBy.push({ modId: info.modId, name: info.name || info.modId });
    }
  }
  return { modCount: parsed.length, missing: [...missingMap.values()] };
}

/**
 * 主入口：检测 modsDir 下的缺失必需前置。
 * 返回 { checked, skipped, reason, modCount, missing:[{modId, range, requiredBy:[{modId,name}]}] }
 * 任何异常都吞掉，保证不影响启动。
 */
async function checkLaunchDeps(modsDir, opts = {}) {
  const onLog = typeof opts.onLog === 'function' ? opts.onLog : () => {};
  const result = { checked: false, skipped: false, reason: '', modCount: 0, missing: [] };

  // 离线 / 网差：直接跳过（「就算了」），只留一行日志。
  let online = false;
  try { online = await isOnlineQuick(); } catch { online = false; }
  if (!online) {
    result.skipped = true;
    result.reason = '未联网或网络较差，跳过前置自动检测';
    onLog(`[前置检测] ${result.reason}`);
    return result;
  }

  const jars = collectJars(modsDir);
  if (!jars.length) {
    result.checked = true;
    result.reason = '未发现已安装模组，跳过';
    onLog('[前置检测] 未发现已安装模组，跳过前置依赖检查');
    return result;
  }

  const scan = scanMissingDeps(modsDir);
  result.checked = true;
  result.modCount = scan.modCount;
  result.missing = scan.missing;

  onLog(`[前置检测] 已检查 ${scan.modCount} 个模组的前置依赖`);
  if (scan.missing.length) {
    for (const m of scan.missing) {
      const by = [...new Set(m.requiredBy.map((r) => r.name))].join('、');
      onLog(`[前置检测] ⚠ 缺失必需前置：${m.modId}${m.range ? ` (版本 ${m.range})` : ''}（被 ${by} 需要）`);
    }
    onLog(`[前置检测] 共发现 ${scan.missing.length} 个缺失的前置，建议到「下载」页补齐后再启动`);
  } else {
    onLog('[前置检测] 未发现缺失的必需前置依赖');
  }
  return result;
}

module.exports = { checkLaunchDeps, scanMissingDeps, isOnlineQuick, parseJar };
