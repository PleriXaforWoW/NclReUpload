'use strict';
/**
 * 存档瘦身引擎（NCL V1.0.17）
 *
 * 自己按公开 Anvil 格式规范实现，不照抄任何项目。
 * 核心：按区块 InhabitedTime（玩家在该区块累计停留 tick 数）清理"路过但从未建设"
 * 的低活跃区块——这是存档膨胀的主因。
 *
 * 安全设计（对齐同类工具的最佳实践）：
 *   - 预览与执行分离：preview() 只读，返回将要删除的区块数与预计释放空间
 *   - 三文件锁步：region / entities / poi 按同一批区块下标决策，杜绝"有地形无实体"
 *   - 强制加载保护：level.dat 记录的世界生成区域通常 InhabitedTime=0，需白名单保护
 *     （出生点区块、强制加载区块永不删除）
 *   - 损坏区块保留：解析失败的区块一律保留，绝不因无法读取而删除用户数据
 *   - 立即执行前由调用方强制创建完整备份（world-editor 层负责）
 *
 * 纯逻辑：deps 注入文件读取；返回决策列表，写回由 world-editor 调用 anvil.rebuildRegion。
 */

const anvil = require('./anvil');
const nbt = require('./nbt-editor');
const T = nbt.T;

/** 从区块 NBT 取 InhabitedTime（Long，存为十进制字符串） */
function inhabitedOf(doc) {
  const root = doc.root;
  if (!root || root.t !== T.COMPOUND) return 0;
  const e = (root.v || []).find((x) => x.k === 'InhabitedTime' && x.n && (x.n.t === T.LONG || x.n.t === T.INT));
  if (!e) return 0;
  const n = Number(e.n.v);
  return Number.isFinite(n) ? n : 0;
}

/** 从区块 NBT 取坐标（xPos/zPos），用于保护出生点附近 */
function chunkPos(doc) {
  const root = doc.root;
  const x = (root.v || []).find((e) => e.k === 'xPos' && e.n && e.n.t === T.INT);
  const z = (root.v || []).find((e) => e.k === 'zPos' && e.n && e.n.t === T.INT);
  return { x: x ? x.n.v : 0, z: z ? z.n.v : 0 };
}

/**
 * 扫描一个维度目录，返回每个区块的活跃度信息（只读）。
 * deps.readBytes(file) 可选，默认使用 fs。
 * 返回 { files:[{name, rx, rz, chunks:[{index,cx,cz,inhabited,sectors,bytes,keepReason}]}], totalChunks, totalBytes }
 */
function scanRegionDir(worldDir, relDir, opts, deps) {
  const fs = require('fs');
  const readBytes = (deps && deps.readBytes) || ((f) => fs.readFileSync(f));
  const threshold = (opts && Number(opts.threshold)) || 0; // InhabitedTime 阈值（tick）
  const protectRadius = (opts && Number(opts.protectRadius)) || 2; // 出生点保护半径（区块）
  const protectSet = (opts && opts.protectChunks) || []; // 额外保护 {{x,z}}
  const listRegion = (deps && deps.listRegionFiles) || anvil.listRegionFiles;
  const files = listRegion(worldDir, relDir);
  const out = { dir: relDir, files: [], totalChunks: 0, totalBytes: 0, deletableChunks: 0, deletableBytes: 0 };

  for (const f of files) {
    let buf;
    try { buf = readBytes(f.path); } catch (_) { continue; }
    let metas;
    try { metas = anvil.listChunks(buf, f.rx, f.rz); } catch (_) { continue; }
    const chunks = [];
    for (const m of metas) {
      let inhabited = 0, parseOk = true;
      try {
        const doc = anvil.readChunk(buf, m);
        inhabited = inhabitedOf(doc);
      } catch (_) { parseOk = false; }
      // 保护规则
      let keepReason = null;
      if (!parseOk) keepReason = '无法解析（保留）';
      else if (Math.abs(m.cx) <= protectRadius && Math.abs(m.cz) <= protectRadius) keepReason = '出生点保护区';
      else if (protectSet.some((p) => p.x === m.cx && p.z === m.cz)) keepReason = '强制加载区';
      else if (inhabited > threshold) keepReason = '活跃区块';
      const bytes = m.sectors * anvil.SECTOR;
      const deletable = !keepReason && parseOk;
      chunks.push({ index: m.index, cx: m.cx, cz: m.cz, inhabited, sectors: m.sectors, bytes, deletable, keepReason });
      out.totalChunks++;
      out.totalBytes += bytes;
      if (deletable) { out.deletableChunks++; out.deletableBytes += bytes; }
    }
    out.files.push({ name: f.name, path: f.path, rx: f.rx, rz: f.rz, chunks });
  }
  return out;
}

/**
 * 生成删除决策：对三个维度目录（region / entities / poi）用同一套 (rx,rz,index) 判定。
 * 返回 { plan:[{dir,file,indexes:Set}], deleteCount, freeBytes }
 */
function buildSlimPlan(worldDir, opts, deps) {
  const dirs = ['region', 'entities', 'poi'];
  // 以 region 目录的活跃度为准
  const primary = scanRegionDir(worldDir, 'region', opts, deps);
  // 收集要删除的 (file, index) 集合
  const delMap = new Map(); // "dir|file" -> Set(index)
  for (const f of primary.files) {
    const idx = f.chunks.filter((c) => c.deletable).map((c) => c.index);
    if (!idx.length) continue;
    delMap.set('region|' + f.name, new Set(idx));
  }
  // 三文件锁步：同名 .mca 用相同 index 决策
  for (const dir of dirs) {
    if (dir === 'region') continue;
    for (const key of Array.from(delMap.keys())) {
      const file = key.split('|')[1];
      delMap.set(dir + '|' + file, new Set(delMap.get('region|' + file)));
    }
  }
  const plan = [];
  let deleteCount = 0, freeBytes = 0;
  for (const [key, indexes] of delMap) {
    const [dir, file] = key.split('|');
    // 估算释放空间：从 primary 对应区块的 bytes
    let bytes = 0;
    const pf = primary.files.find((f) => f.name === file);
    if (pf) for (const c of pf.chunks) if (indexes.has(c.index)) bytes += c.bytes;
    plan.push({ dir, file, indexes: Array.from(indexes) });
    if (dir === 'region') { deleteCount += indexes.size; freeBytes += bytes; }
  }
  return { ok: true, plan, deleteCount, freeBytes, primary: { totalChunks: primary.totalChunks, totalBytes: primary.totalBytes } };
}

/** human size */
function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

module.exports = {
  inhabitedOf, chunkPos, scanRegionDir, buildSlimPlan, humanSize,
};
