'use strict';
/**
 * 资源包 / 光影包管理（1.12.10）。
 *
 * 资源包与光影包的启用状态存在游戏根目录的 options.txt 里：
 *   resourcePacks:[{"location":"minecraft:default"},{"location":"file/MyPack.zip"}]
 *   shaderPack:file/MyShaders.zip  （或 minecraft:none / 空）
 * 文件本体在 resourcepacks/ 与 shaderpacks/ 两个文件夹。
 *
 * 设计要点：
 *  - 解析采用「保留其余行、只替换两个键对应行」策略，避免破坏 options.txt 其它设置
 *  - 纯函数（解析 / 序列化 / 启用顺序抽取）与 IO（列 / 启用 / 排序 / 打开）分离，便于单测
 *  - 只允许操作游戏根目录内的 resourcepacks/ shaderpacks/，shaderPack 单值、resourcePacks 为有序数组
 */
const fs = require('fs');
const path = require('path');

const KINDS = ['resourcepacks', 'shaderpacks'];

/** 解析 options.txt（纯函数）。逐行 key:value；resourcePacks 值是 JSON 数组，shaderPack 为单值。 */
function parseOptions(text) {
  const lines = String(text || '').split(/\r?\n/);
  let resourcePacks = [];
  let shaderPack = '';
  let rpIdx = -1, spIdx = -1;
  lines.forEach((line, i) => {
    const m = /^([^:\n]+):(.*)$/.exec(line);
    if (!m) return;
    const key = m[1].trim(), val = m[2];
    if (key === 'resourcePacks') {
      rpIdx = i;
      try { const a = JSON.parse(val); if (Array.isArray(a)) resourcePacks = a; } catch (_) {}
    } else if (key === 'shaderPack') {
      spIdx = i; shaderPack = val;
    }
  });
  return { lines, resourcePacks, shaderPack, rpIdx, spIdx };
}

/** 仅替换 resourcePacks / shaderPack 两行，其余行原样保留（纯函数）。 */
function serializeOptions(parsed, resourcePacks, shaderPack) {
  const lines = parsed.lines.slice();
  const rpLine = 'resourcePacks:' + JSON.stringify(resourcePacks);
  const spLine = 'shaderPack:' + shaderPack;
  if (parsed.rpIdx >= 0) lines[parsed.rpIdx] = rpLine; else lines.push(rpLine);
  if (parsed.spIdx >= 0) lines[parsed.spIdx] = spLine; else lines.push(spLine);
  return lines.join('\n');
}

/** 从 resourcePacks 数组抽取启用的用户包文件名（去掉 minecraft: 内置与 file/ 前缀），保留顺序。 */
function enabledResourceNames(resourcePacks) {
  const out = [];
  for (const e of (resourcePacks || [])) {
    const loc = (e && e.location) || '';
    if (loc.startsWith('minecraft:')) continue;
    const m = /^file\/(.+)$/.exec(loc);
    if (m) out.push(m[1]);
  }
  return out;
}

/** shaderPack 单值抽取启用的文件名（无则返回 ''）。 */
function enabledShaderName(shaderPack) {
  const m = /^file\/(.+)$/.exec(String(shaderPack || ''));
  return m ? m[1] : '';
}

/** 把某个用户包名加入 resourcePacks 数组（置于其它用户包之前、内置包之后，即较高优先级）。 */
function addResource(name, resourcePacks) {
  const arr = (resourcePacks || []).slice();
  const loc = 'file/' + name;
  // 先移除已有的同名项
  const filtered = arr.filter((e) => (e && e.location) !== loc);
  // 找到最后一个内置包之后插入；没有内置包则插到末尾
  let insertAt = filtered.length;
  for (let i = filtered.length - 1; i >= 0; i--) {
    if ((filtered[i].location || '').startsWith('minecraft:')) { insertAt = i + 1; break; }
  }
  filtered.splice(insertAt, 0, { location: loc });
  return filtered;
}

function removeResource(name, resourcePacks) {
  const loc = 'file/' + name;
  return (resourcePacks || []).filter((e) => (e && e.location) !== loc);
}

/** 在 resourcePacks 数组内上移 / 下移某用户包（dir: -1 上移 / +1 下移；影响优先级）。 */
function moveResource(name, resourcePacks, dir) {
  const arr = (resourcePacks || []).slice();
  const loc = 'file/' + name;
  const idx = arr.findIndex((e) => (e && e.location) === loc);
  if (idx < 0) return arr;
  const target = idx + dir;
  if (target < 0 || target >= arr.length) return arr;
  // 不与内置包交换：目标若是内置包则忽略移动
  if ((arr[target].location || '').startsWith('minecraft:')) return arr;
  const tmp = arr[idx]; arr[idx] = arr[target]; arr[target] = tmp;
  return arr;
}

// ---------------------------------------------------------------- IO
function optionsPath(gameDir) { return path.join(gameDir, 'options.txt'); }
function readOptions(gameDir) {
  if (!fs.existsSync(optionsPath(gameDir))) return { lines: [], resourcePacks: [], shaderPack: '' };
  return parseOptions(fs.readFileSync(optionsPath(gameDir), 'utf8'));
}
function writeOptions(gameDir, parsed, resourcePacks, shaderPack) {
  fs.writeFileSync(optionsPath(gameDir), serializeOptions(parsed, resourcePacks, shaderPack), 'utf8');
}

function listPacks(gameDir) {
  const parsed = readOptions(gameDir);
  const out = {};
  for (const kind of KINDS) {
    const dir = path.join(gameDir, kind);
    const enabled = kind === 'resourcepacks'
      ? new Set(enabledResourceNames(parsed.resourcePacks))
      : null;
    const activeShader = kind === 'shaderpacks' ? enabledShaderName(parsed.shaderPack) : '';
    let files = [];
    try { files = fs.readdirSync(dir).filter((n) => /\.zip$/i.test(n)).sort(); } catch (_) {}
    out[kind] = files.map((n) => ({
      name: n,
      enabled: kind === 'resourcepacks' ? enabled.has(n) : (n === activeShader),
    }));
  }
  return out;
}

function setEnabled(gameDir, kind, name, enabled) {
  if (!KINDS.includes(kind)) throw new Error('未知的包类型：' + kind);
  const parsed = readOptions(gameDir);
  let resourcePacks = parsed.resourcePacks;
  let shaderPack = parsed.shaderPack;
  if (kind === 'resourcepacks') {
    resourcePacks = enabled ? addResource(name, resourcePacks) : removeResource(name, resourcePacks);
  } else {
    shaderPack = enabled ? ('file/' + name) : 'minecraft:none';
  }
  if (!fs.existsSync(path.join(gameDir, kind, name))) throw new Error('找不到包文件：' + name);
  writeOptions(gameDir, parsed, resourcePacks, shaderPack);
  return { ok: true, enabled: !!enabled };
}

function movePack(gameDir, kind, name, dir) {
  if (kind !== 'resourcepacks') throw new Error('仅 resourcepacks 支持排序');
  const parsed = readOptions(gameDir);
  const resourcePacks = moveResource(name, parsed.resourcePacks, dir);
  writeOptions(gameDir, parsed, resourcePacks, parsed.shaderPack);
  return { ok: true };
}

function openFolder(gameDir, kind) {
  if (!KINDS.includes(kind)) throw new Error('未知的包类型：' + kind);
  const dir = path.join(gameDir, kind);
  fs.mkdirSync(dir, { recursive: true });
  return { ok: true, path: dir };
}

module.exports = {
  KINDS, parseOptions, serializeOptions,
  enabledResourceNames, enabledShaderName, addResource, removeResource, moveResource,
  optionsPath, readOptions, writeOptions, listPacks, setEnabled, movePack, openFolder,
};
