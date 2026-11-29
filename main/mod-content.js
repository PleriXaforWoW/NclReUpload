'use strict';
/**
 * 存档「非原版内容」检测 + ID 翻译（NCL V1.0.19）
 *
 * 为什么要这个模块：
 *   存档里可能出现模组方块/物品，它们的 ID 不属于原版命名空间，例如
 *   twilightforest:twilight_oak_log、botania:mana_table。老版本的存档编辑器
 *   只看 minecraft: 前缀，遇到这些 ID 会「不认识」，玩家也看不懂英文 ID。
 *   本模块只读扫描整个存档，回答三个问题：
 *     1. 这个存档里有没有不属于原版的东西？
 *     2. 它们分别是什么（ID + 出现次数 + 属于哪个模组）？
 *     3. 能不能读懂（从模组 jar 的 zh_cn.json 里读出中文名）？
 *
 * 安全原则：**纯只读**。不写任何文件、不碰原档一个字节，仅统计与翻译。
 *
 * ID 翻译的来源（按优先级）：
 *   1. 模组 jar 内 assets/<modid>/lang/zh_cn.json 的 block./item. 键（官方中文）
 *   2. 同 jar 的 en_us.json（英文兜底，至少可读）
 *   3. 都没有则留空，前端回退显示原始 ID
 * 键匹配兼容 1.13+ 的 block.<ns>.<path> 与旧版的 tile.<path>.name 两种写法。
 *
 * 依赖注入：fs / zip 操作都走 deps，便于单测注入内存实现。
 */

const fs = require('fs');
const path = require('path');
const anvil = require('./anvil');
const nbt = require('./nbt-editor');
const blockReplacer = require('./block-replacer');
const itemReplacer = require('./item-replacer');

function makeDeps(overrides) {
  const AdmZip = require('adm-zip');
  return Object.assign({
    exists: (p) => { try { return fs.existsSync(p); } catch (_) { return false; } },
    readFile: (p) => fs.readFileSync(p),
    readDir: (p) => fs.readdirSync(p, { withFileTypes: true }),
    stat: (p) => fs.statSync(p),
    // 递归列出目录下的 .jar（含一层子目录，如 mods/fabric/）
    listJars: (dir) => {
      const out = [];
      const walk = (d, depth) => {
        let entries;
        try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
        for (const e of entries) {
          const full = path.join(d, e.name);
          if (e.isDirectory()) { if (depth < 3) walk(full, depth + 1); }
          else if (e.isFile() && /\.jar$/i.test(e.name)) out.push(full);
        }
      };
      walk(dir, 0);
      return out;
    },
    // jar 内所有条目路径
    readZipNames: (jar) => {
      try { return new AdmZip(jar).getEntries().map((e) => e.entryName); } catch (_) { return []; }
    },
    // jar 内某条目文本
    readZipEntry: (jar, entry) => {
      try { const e = new AdmZip(jar).getEntry(entry); return e ? e.getData().toString('utf8') : null; } catch (_) { return null; }
    },
  }, overrides || {});
}

/** 一条 NBT 节点是不是 compound */
const isComp = (n) => !!(n && n.t === nbt.T.COMPOUND);

/**
 * 用注入的 deps 列出某目录下的 .mca 文件（不依赖真实 fs）
 */
function listMca(worldDir, relDir, deps) {
  const dir = path.join(worldDir, relDir);
  if (!deps.exists(dir)) return [];
  const out = [];
  for (const e of deps.readDir(dir)) {
    if (!e.isFile() || !anvil.REGION_RE.test(e.name)) continue;
    const parsed = anvil.parseRegionName(e.name) || {};
    out.push({ name: e.name, path: path.join(dir, e.name), ...parsed });
  }
  return out;
}

/** 列出所有维度下的 region / entities / poi 目录（与 world-editor 保持一致） */
function allRegionDirs(worldDir, deps) {
  const dirs = [];
  for (const d of ['region', 'entities', 'poi']) {
    const p = path.join(worldDir, d);
    if (deps.exists(p)) dirs.push({ rel: d, path: p });
  }
  const entries = deps.exists(worldDir) ? deps.readDir(worldDir) : [];
  for (const e of entries) {
    if (!e.isDirectory() || !/^DIM-?\d+$/.test(e.name)) continue;
    for (const sub of ['region', 'entities', 'poi']) {
      const p = path.join(worldDir, e.name, sub);
      if (deps.exists(p)) dirs.push({ rel: path.join(e.name, sub), path: p });
    }
  }
  const dimsRoot = path.join(worldDir, 'dimensions');
  if (deps.exists(dimsRoot)) {
    for (const ns of deps.readDir(dimsRoot)) {
      if (!ns.isDirectory()) continue;
      for (const dim of deps.readDir(path.join(dimsRoot, ns.name))) {
        if (!dim.isDirectory()) continue;
        for (const sub of ['region', 'entities', 'poi']) {
          const p = path.join(dimsRoot, ns.name, dim.name, sub);
          if (deps.exists(p)) dirs.push({ rel: path.join('dimensions', ns.name, dim.name, sub), path: p });
        }
      }
    }
  }
  return dirs;
}

/** ID 是否「原版范畴」：minecraft: 前缀、无命名空间、或旧版纯数字 ID */
function isVanillaId(id) {
  if (id == null) return true;
  const s = String(id).trim();
  if (!s) return true;
  if (/^\d+$/.test(s)) return true; // 旧版数字 ID
  const i = s.indexOf(':');
  if (i < 0) return true; // 省略命名空间视为原版
  return s.slice(0, i).toLowerCase() === 'minecraft';
}

/** 拆出命名空间与路径 */
function splitId(id) {
  const s = String(id == null ? '' : id).trim();
  const i = s.indexOf(':');
  return i < 0
    ? { ns: 'minecraft', path: s }
    : { ns: s.slice(0, i).toLowerCase(), path: s.slice(i + 1) };
}

/** 为一个 ID 生成所有可能的语言键（1.13+ 与旧版写法都覆盖） */
function langKeys(id) {
  const { ns, path } = splitId(id);
  const p = path.replace(/^minecraft:/, '');
  const keys = [];
  const push = (k) => { if (k && keys.indexOf(k) < 0) keys.push(k); };
  push('block.' + ns + '.' + p);
  push('item.' + ns + '.' + p);
  if (ns !== 'minecraft') { push('block.' + p); push('item.' + p); }
  push('tile.' + p + '.name');
  push('item.' + p + '.name');
  // path 本身可能带命名空间（极少数），也直接试一次
  push('block.' + path);
  push('item.' + path);
  return keys;
}

/** 从 jar 元数据里取模组显示名 */
function extractModName(text, rel) {
  try {
    if (/fabric\.mod\.json$/.test(rel) || /quilt\.mod\.json$/.test(rel)) {
      const j = JSON.parse(text);
      return j.name || j.id || '';
    }
    if (/mods\.toml$/i.test(rel)) {
      // displayName="XXX" 取第一个非 minecraft 的
      const m = text.match(/displayName\s*=\s*["']([^"']+)["']/);
      return m ? m[1] : '';
    }
    if (/mcmod\.info$/i.test(rel)) {
      const arr = JSON.parse(text);
      const a = Array.isArray(arr) ? arr[0] : arr;
      return (a && (a.name || a.modid)) || '';
    }
  } catch (_) {}
  return '';
}

/**
 * 读取 mods 目录下所有 jar 的语言文件，构建 { langKey: {zh,en,mod} } 映射。
 * 只关心 zh_cn.json / en_us.json，且仅在 assets 下的 lang 目录里。
 */
function buildLangMap(modsDir, deps) {
  const map = Object.create(null);
  if (!modsDir || !deps.exists(modsDir)) return { map, jars: 0, entries: 0, mods: [] };
  const jars = deps.listJars(modsDir);
  const mods = [];
  for (const jar of jars) {
    const names = deps.readZipNames(jar) || [];
    // 模组显示名
    let modName = '';
    for (const rel of names) {
      if (/(^|\/)(fabric\.mod\.json|quilt\.mod\.json|META-INF\/mods\.toml|META-INF\/neoforge\.mods\.toml|mcmod\.info)$/i.test(rel)) {
        const txt = deps.readZipEntry(jar, rel);
        if (txt) { modName = extractModName(txt, rel); if (modName) break; }
      }
    }
    // 语言文件：zh_cn 优先、en_us 兜底
    const langFiles = names.filter((n) => /^assets\/[^/]+\/lang\/(zh_cn|en_us)\.json$/i.test(n));
    // 把同一个 jar 的 en_us 先读、zh_cn 后读，保证中文覆盖英文
    langFiles.sort((a, b) => (/zh_cn/i.test(a) ? 1 : 0) - (/zh_cn/i.test(b) ? 1 : 0));
    for (const rel of langFiles) {
      const txt = deps.readZipEntry(jar, rel);
      if (!txt) continue;
      let obj;
      try { obj = JSON.parse(txt); } catch (_) { continue; }
      const isZh = /zh_cn/i.test(rel);
      for (const k of Object.keys(obj)) {
        const v = obj[k];
        if (typeof v !== 'string' || !v) continue;
        const cur = map[k] || (map[k] = { zh: '', en: '', mod: '' });
        if (isZh) cur.zh = v; else if (!cur.en) cur.en = v;
        if (modName && !cur.mod) cur.mod = modName;
      }
    }
    if (modName) mods.push({ name: modName, jar: path.basename(jar) });
  }
  return { map, jars: jars.length, entries: Object.keys(map).length, mods };
}

/** 用一个 ID 查翻译表，返回 {name,key,mod,lang} 或 null */
function translateId(id, langMap) {
  const keys = langKeys(id);
  for (const k of keys) {
    const hit = langMap[k];
    if (hit) {
      const name = hit.zh || hit.en || '';
      if (name) return { name, key: k, mod: hit.mod || '', lang: hit.zh ? 'zh' : 'en' };
    }
  }
  return null;
}

/**
 * 只读扫描整个存档，收集所有方块/物品 ID 及出现次数。
 * 覆盖：地形区块调色板、方块实体容器 Items、区块实体、玩家背包/末影箱。
 */
function scanIds(worldDir, deps) {
  const blocks = Object.create(null);
  const items = Object.create(null);
  const bump = (o, id) => { if (id) o[id] = (o[id] || 0) + 1; };
  let chunks = 0, regionFiles = 0;

  for (const dir of allRegionDirs(worldDir, deps)) {
    for (const f of listMca(worldDir, dir.rel, deps)) {
      regionFiles++;
      let buf;
      try { buf = deps.readFile(f.path); } catch (_) { continue; }
      let metas;
      try { metas = anvil.listChunks(buf, f.rx, f.rz); } catch (_) { continue; }
      for (const m of metas) {
        let doc;
        try { doc = anvil.readChunk(buf, m); } catch (_) { continue; }
        chunks++;
        const root = doc.root;
        // —— 方块调色板（仅地形 region 目录）——
        if (/(^|\/)region$/.test(dir.rel)) {
          const fsec = blockReplacer.findSections(root);
          if (fsec) for (const sec of fsec.sections.v) {
            const pal = blockReplacer.findPalette(sec);
            if (!pal) continue;
            for (const entry of pal.v) bump(blocks, blockReplacer.paletteId(entry));
          }
        }
        // —— 方块实体容器 Items ——
        for (const key of ['block_entities', 'BlockEntities']) {
          const be = (root.v || []).find((x) => x.k === key && x.n && x.n.t === nbt.T.LIST);
          if (!be) continue;
          for (const ent of be.n.v) {
            if (!isComp(ent)) continue;
            for (const ik of ['Items', 'items']) {
              const its = ent.v.find((x) => x.k === ik && x.n && x.n.t === nbt.T.LIST);
              if (its) for (const st of its.n.v) bump(items, itemReplacer.stackId(st));
            }
          }
        }
        // —— 区块实体（掉落物 / 矿车 etc）——
        for (const key of ['entities', 'Entities']) {
          const en = (root.v || []).find((x) => x.k === key && x.n && x.n.t === nbt.T.LIST);
          if (!en) continue;
          const walk = (e) => {
            if (!isComp(e)) return;
            for (const ik of ['Items', 'Inventory']) {
              const its = e.v.find((x) => x.k === ik && x.n && x.n.t === nbt.T.LIST);
              if (its) for (const st of its.n.v) bump(items, itemReplacer.stackId(st));
            }
            // 掉落物实体 Item
            const eid = (e.v.find((x) => x.k === 'id' && x.n && x.n.t === nbt.T.STRING) || {}).n;
            if (eid && String(eid.v).toLowerCase() === 'minecraft:item') {
              const it = e.v.find((x) => x.k === 'Item' && x.n && isComp(x.n));
              if (it) bump(items, itemReplacer.stackId(it.n));
            }
            const pass = e.v.find((x) => x.k === 'Passengers' && x.n && x.n.t === nbt.T.LIST);
            if (pass) for (const sub of pass.n.v) walk(sub);
          };
          for (const e of en.n.v) walk(e);
        }
      }
    }
  }

  // —— 玩家背包 / 末影箱（playerdata/*.dat）——
  const pd = path.join(worldDir, 'playerdata');
  if (deps.exists(pd)) {
    for (const e of deps.readDir(pd)) {
      if (!e.isFile() || !/\.dat$/i.test(e.name)) continue;
      try {
        const raw = deps.readFile(path.join(pd, e.name));
        const doc = nbt.parseDoc(nbt.isGzip(raw) ? require('zlib').gunzipSync(raw) : raw);
        for (const key of ['Inventory', 'EnderItems']) {
          const its = (doc.root.v || []).find((x) => x.k === key && x.n && x.n.t === nbt.T.LIST);
          if (its) for (const st of its.n.v) bump(items, itemReplacer.stackId(st));
        }
      } catch (_) {}
    }
  }

  return { blocks, items, chunks, regionFiles };
}

/** 把计数对象整理成「非原版」清单，附带翻译 */
function toModList(countObj, langMap, kind) {
  const out = [];
  for (const id of Object.keys(countObj)) {
    if (isVanillaId(id)) continue;
    const { ns, path } = splitId(id);
    const t = translateId(id, langMap);
    out.push({
      id,
      kind,
      ns,
      path,
      count: countObj[id],
      zh: t && t.lang === 'zh' ? t.name : '',
      en: t && t.lang === 'en' ? t.name : '',
      name: t ? t.name : '',
      mod: t && t.mod ? t.mod : '',
      lang: t ? t.lang : '',
    });
  }
  out.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  return out;
}

/**
 * 主入口：只读检测存档里的非原版内容，并尝试翻译 ID。
 * @param {string} worldDir 存档目录
 * @param {object} opts { modsDir?: string }  模组目录；不传则从存档路径推断
 * @param {object} overrides deps 覆盖（测试用）
 */
function detect(worldDir, opts, overrides) {
  const deps = makeDeps(overrides);
  if (!deps.exists(worldDir)) return { ok: false, error: '世界目录不存在' };
  const o = opts || {};
  // 存档通常位于 <gameDir>/saves/<world>，往上两级就是 gameDir
  const gameDir = path.dirname(path.dirname(path.resolve(worldDir)));
  const modsDir = o.modsDir || path.join(gameDir, 'mods');

  const scanned = scanIds(worldDir, deps);
  const lang = buildLangMap(modsDir, deps);
  const modBlocks = toModList(scanned.blocks, lang.map, 'block');
  const modItems = toModList(scanned.items, lang.map, 'item');

  // 按命名空间聚合，方便前端按模组分组显示
  const byNs = Object.create(null);
  for (const it of modBlocks.concat(modItems)) {
    const g = byNs[it.ns] || (byNs[it.ns] = { ns: it.ns, blocks: 0, items: 0, occurrences: 0 });
    if (it.kind === 'block') g.blocks++; else g.items++;
    g.occurrences += it.count;
  }
  const namespaces = Object.keys(byNs).map((k) => byNs[k]).sort((a, b) => b.occurrences - a.occurrences);

  return {
    ok: true,
    worldDir,
    name: path.basename(worldDir),
    scanned: {
      chunks: scanned.chunks,
      regionFiles: scanned.regionFiles,
      blockIds: Object.keys(scanned.blocks).length,
      itemIds: Object.keys(scanned.items).length,
    },
    modsDir,
    lang: { jars: lang.jars, entries: lang.entries, mods: lang.mods },
    hasMods: modBlocks.length > 0 || modItems.length > 0,
    modBlocks,
    modItems,
    namespaces,
  };
}

module.exports = {
  makeDeps, isVanillaId, splitId, langKeys, extractModName,
  buildLangMap, translateId, scanIds, toModList, detect, allRegionDirs, listMca,
};
