'use strict';
/**
 * 存档编辑器整合层（NCL V1.0.17）
 *
 * 把三个引擎（方块替换 / 物品替换 / 存档瘦身）整合成统一入口。
 * 最关键的安全设计：**永远输出到新目录**——src 世界只读，dest 是副本，
 * 所有修改都发生在副本上。原档一个字节都不碰。用户确认满意后自行替换。
 *
 * 流程：
 *   analyze(worldDir)   → 只读扫描：世界信息、方块/物品样本、瘦身估算
 *   apply(worldDir, outDir, ops) → 复制世界到 outDir，在副本上执行 ops，
 *                                  返回每步改动统计
 *
 * ops 格式（可组合，按顺序执行）：
 *   { type:'block', rules:[{from,to,mode}] }
 *   { type:'item',  rules:[{from,to,mode}] }
 *   { type:'slim',  threshold, protectRadius, protectChunks }
 *
 * 依赖注入：fs 操作可通过 deps 覆盖，便于单测；默认用 Node fs。
 */

const fs = require('fs');
const path = require('path');
const anvil = require('./anvil');
const nbt = require('./nbt-editor');
const blockReplacer = require('./block-replacer');
const itemReplacer = require('./item-replacer');
const worldSlim = require('./world-slim');

function makeDeps(overrides) {
  return Object.assign({
    exists: (p) => fs.existsSync(p),
    readFile: (p) => fs.readFileSync(p),
    writeFile: (p, b) => fs.writeFileSync(p, b),
    copyFile: (a, b) => fs.copyFileSync(a, b),
    mkdir: (p) => fs.mkdirSync(p, { recursive: true }),
    readDir: (p) => fs.readdirSync(p, { withFileTypes: true }),
    rm: (p) => fs.rmSync(p, { recursive: true, force: true }),
    stat: (p) => fs.statSync(p),
  }, overrides || {});
}

/** 递归复制目录（忽略 .mca 也可指定），返回复制文件数 */
function copyDir(src, dst, deps, filter) {
  deps.mkdir(dst);
  let count = 0;
  for (const e of deps.readDir(src)) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) count += copyDir(s, d, deps, filter);
    else if (e.isFile()) {
      if (filter && !filter(s, e.name)) continue;
      deps.copyFile(s, d);
      count++;
    }
  }
  return count;
}

/** 用注入的 deps 列出某目录下的 .mca 文件（不依赖真实 fs，便于测试） */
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

/** 列出所有维度目录下的 region 文件：region / entities / poi / DIM 维度下的 region 等 */
function allRegionDirs(worldDir, deps) {
  const dirs = [];
  const top = ['region', 'entities', 'poi'];
  for (const d of top) {
    const p = path.join(worldDir, d);
    if (deps.exists(p)) dirs.push({ rel: d, path: p });
  }
  // 维度目录：DIM-1, DIM1, dimensions/<ns>/<name>
  const entries = deps.exists(worldDir) ? deps.readDir(worldDir) : [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (/^DIM-?\d+$/.test(e.name)) {
      for (const sub of ['region', 'entities', 'poi']) {
        const p = path.join(worldDir, e.name, sub);
        if (deps.exists(p)) dirs.push({ rel: path.join(e.name, sub), path: p });
      }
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

/** 只读分析世界：返回概览 + 方块/物品统计样本 + 瘦身估算 */
function analyze(worldDir, opts, overrides) {
  const deps = makeDeps(overrides);
  const out = { ok: true, worldDir, name: path.basename(worldDir), totalBytes: 0, fileCount: 0, regionFiles: 0, chunks: 0 };
  if (!deps.exists(worldDir)) return { ok: false, error: '世界目录不存在' };

  // 统计总体积
  const walk = (d) => {
    for (const e of deps.readDir(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) { out.fileCount++; try { out.totalBytes += deps.stat(p).size; } catch (_) {} }
    }
  };
  walk(worldDir);

  const dirs = allRegionDirs(worldDir, deps);
  const samples = { blocks: {}, items: {} };
  for (const dir of dirs) {
    for (const f of listMca(worldDir, dir.rel, deps)) {
      out.regionFiles++;
      let buf;
      try { buf = deps.readFile(f.path); } catch (_) { continue; }
      let metas;
      try { metas = anvil.listChunks(buf, f.rx, f.rz); } catch (_) { continue; }
      out.chunks += metas.length;
      for (const m of metas) {
        let doc;
        try { doc = anvil.readChunk(buf, m); } catch (_) { continue; }
        // 方块样本
        const fsec = blockReplacer.findSections(doc.root);
        if (fsec) {
          for (const sec of fsec.sections.v) {
            const pal = blockReplacer.findPalette(sec);
            if (!pal) continue;
            for (const entry of pal.v) {
              const id = blockReplacer.paletteId(entry);
              if (id) samples.blocks[id] = (samples.blocks[id] || 0) + 1;
            }
          }
        }
        // 物品样本（block_entities.Items）
        for (const root of [doc.root]) {
          const be = (root.v || []).find((x) => x.k === 'block_entities' && x.n && x.n.t === nbt.T.LIST);
          if (be) for (const ent of be.n.v) {
            const items = (ent.v || []).find((x) => x.k === 'Items' && x.n && x.n.t === nbt.T.LIST);
            if (items) for (const st of items.n.v) {
              const id = itemReplacer.stackId(st);
              if (id) samples.items[id] = (samples.items[id] || 0) + 1;
            }
          }
        }
      }
    }
  }
  const topN = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 30).map(([id, count]) => ({ id, count }));
  out.topBlocks = topN(samples.blocks);
  out.topItems = topN(samples.items);
  out.humanSize = worldSlim.humanSize(out.totalBytes);
  return out;
}

/** 瘦身预览（只读） */
function previewSlim(worldDir, opts, overrides) {
  const deps = makeDeps(overrides);
  const plan = worldSlim.buildSlimPlan(worldDir, opts, { readBytes: deps.readFile, listRegionFiles: (wd, d) => listMca(wd, d, deps) });
  plan.humanFree = worldSlim.humanSize(plan.freeBytes);
  return plan;
}

/**
 * 执行编辑：复制世界到 outDir，在副本上按 ops 顺序处理。
 * 返回 { ok, outDir, copiedFiles, steps:[{type,...stats}], errors:[] }
 */
function apply(worldDir, outDir, ops, overrides) {
  const deps = makeDeps(overrides);
  if (!deps.exists(worldDir)) return { ok: false, error: '源世界不存在' };
  if (path.resolve(outDir) === path.resolve(worldDir)) return { ok: false, error: '输出目录不能等于源目录（会覆盖原档）' };
  if (deps.exists(outDir)) deps.rm(outDir);
  const copied = copyDir(worldDir, outDir, deps);
  const steps = [], errors = [];

  // 瘦身：删除区块（跨所有维度目录，三文件锁步）
  const slimOp = (ops || []).find((o) => o.type === 'slim');
  if (slimOp) {
    let deleted = 0, freed = 0;
    const dirs = allRegionDirs(outDir, deps);
    // 以每个维度的 region 为准，删该维度三文件里的相同 index
    for (const dimDir of uniqueDimBases(dirs)) {
      let plan;
      try { plan = worldSlim.buildSlimPlan(path.join(outDir, dimDir), slimOp, { readBytes: deps.readFile, listRegionFiles: (wd, d) => listMca(wd, d, deps) }); }
      catch (e) { errors.push('瘦身扫描失败 ' + dimDir + ': ' + e.message); continue; }
      for (const item of plan.plan) {
        const full = path.join(outDir, dimDir, item.dir, item.file);
        if (!deps.exists(full)) continue;
        try {
          let buf = deps.readFile(full);
          const parsed = anvil.parseRegionName(item.file);
          const idxSet = new Set(item.indexes);
          const delDocs = new Map();
          for (const idx of idxSet) delDocs.set(idx, null);
          const newBuf = anvil.rebuildRegion(buf, parsed.rx, parsed.rz, delDocs);
          deps.writeFile(full, newBuf);
          deleted += item.indexes.length;
        } catch (e) { errors.push('删除区块失败 ' + item.file + ': ' + e.message); }
      }
    }
    steps.push({ type: 'slim', deletedChunks: deleted });
  }

  // 方块替换 / 物品替换：遍历所有 region 文件的所有区块
  const blockOp = (ops || []).find((o) => o.type === 'block');
  const itemOp = (ops || []).find((o) => o.type === 'item');
  if (blockOp || itemOp) {
    let changedChunks = 0, blockMatched = 0, itemMatched = 0;
    const dirs = allRegionDirs(outDir, deps);
    for (const dir of dirs) {
      // 只在 region（地形）目录做方块替换；entities/poi 也可能含物品
      for (const f of listMca(outDir, dir.rel, deps)) {
        let buf;
        try { buf = deps.readFile(f.path); } catch (_) { continue; }
        let metas;
        try { metas = anvil.listChunks(buf, f.rx, f.rz); } catch (_) { continue; }
        const changedDocs = new Map();
        for (const m of metas) {
          let doc;
          try { doc = anvil.readChunk(buf, m); } catch (_) { continue; }
          let dirty = false;
          if (blockOp && /(^|\/)region$/.test(dir.rel)) {
            const r = blockReplacer.replaceInChunk(doc, blockOp);
            if (r.matched) { blockMatched += r.matched; dirty = true; }
          }
          if (itemOp) {
            const r = itemReplacer.replaceInChunk(doc, itemOp);
            if (r.matched) { itemMatched += r.matched; dirty = true; }
          }
          if (dirty) { changedDocs.set(m.index, doc); changedChunks++; }
        }
        if (changedDocs.size) {
          try {
            const newBuf = anvil.rebuildRegion(buf, f.rx, f.rz, changedDocs);
            deps.writeFile(f.path, newBuf);
          } catch (e) { errors.push('写回区块失败 ' + f.name + ': ' + e.message); }
        }
      }
    }
    // 玩家数据（.dat）里的背包
    if (itemOp) {
      const pd = path.join(outDir, 'playerdata');
      if (deps.exists(pd)) {
        for (const e of deps.readDir(pd)) {
          if (!e.isFile() || !/\.dat$/.test(e.name)) continue;
          const full = path.join(pd, e.name);
          try {
            const raw = deps.readFile(full);
            const nbtBuf = nbt.isGzip(raw) ? require('zlib').gunzipSync(raw) : raw;
            const doc = nbt.parseDoc(nbtBuf);
            const r = itemReplacer.replaceInPlayer(doc, itemOp);
            if (r.matched) {
              itemMatched += r.matched;
              const out = nbt.serializeDoc(doc);
              deps.writeFile(full, require('zlib').gzipSync(out));
            }
          } catch (err) { errors.push('处理玩家数据失败 ' + e.name + ': ' + err.message); }
        }
      }
    }
    steps.push({ type: 'edit', changedChunks, blockMatched, itemMatched });
  }

  return { ok: true, outDir, copiedFiles: copied, steps, errors };
}

/** 从维度目录列表里提取"世界基准目录"（相对 outDir），去重 */
function uniqueDimBases(dirs) {
  const set = new Set();
  for (const d of dirs) {
    const parts = d.rel.split(path.sep);
    // rel 形如 region / DIM1/region / dimensions/ns/dim/region
    set.add(parts.slice(0, -1).join(path.sep) || '.');
  }
  return Array.from(set);
}

module.exports = {
  makeDeps, copyDir, allRegionDirs, analyze, previewSlim, apply, uniqueDimBases,
};
