'use strict';
/**
 * Anvil / MCA 区块文件读写器（NCL V1.0.17）
 *
 * 自己按 Anvil 格式规范实现，不依赖任何第三方库，只复用 Node 内置 zlib。
 * 复用 nbt-editor 的 parseDoc / serializeDoc 处理单个区块的 NBT 树。
 *
 * Anvil region 文件结构（.mca）：
 *   - 头部 4096 字节，分两表，各 1024 项（对应 32x32 区块）：
 *       [0..4095]   位置表：每项 4 字节 = (sector 起始 3 字节 << 8) | sector 数量 1 字节
 *       [4096..8191] 时间戳表：每项 4 字节（Unix 秒）
 *   - 数据区：以 4096 字节为 1 个 sector。每个区块数据 =
 *       4 字节长度（含压缩类型字节）+ 1 字节压缩类型（1=gzip, 2=zlib）+ 压缩后的 chunk NBT
 *
 * 安全约束：
 *   - 只处理世界目录内的 .mca，拒绝路径逃逸
 *   - 限制单文件 512MB、单区块 64MB，防止畸形文件打爆内存
 *   - 写回一律生成新文件（原子替换），不改原始字节流中途落盘
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const nbt = require('./nbt-editor');

const SECTOR = 4096;
const HEADER = SECTOR * 2; // 8192
const CHUNKS_PER_REGION = 1024; // 32*32
const MAX_REGION = 512 * 1024 * 1024;
const MAX_CHUNK = 64 * 1024 * 1024;
const REGION_RE = /^r\.-?\d+\.-?\d+\.mca$/i;

/** 区块坐标 → region 文件名 */
function regionFileName(cx, cz) {
  const rx = Math.floor(cx / 32), rz = Math.floor(cz / 32);
  return `r.${rx}.${rz}.mca`;
}
/** region 文件名 → 区域坐标 */
function parseRegionName(name) {
  const m = /^r\.(-?\d+)\.(-?\d+)\.mca$/i.exec(name || '');
  return m ? { rx: Number(m[1]), rz: Number(m[2]) } : null;
}
/** 区块在 region 内的下标（0..1023） */
function chunkIndex(cx, cz) {
  const lx = ((cx % 32) + 32) % 32, lz = ((cz % 32) + 32) % 32;
  return lx + lz * 32;
}

/** 校验路径是否落在 worldDir 内（防逃逸） */
function safeRegionFile(worldDir, relDir, name) {
  if (!REGION_RE.test(name)) throw new Error('非法 region 文件名：' + name);
  if (name.includes('..') || name.includes('/') || name.includes('\\')) throw new Error('非法 region 路径');
  const dir = path.resolve(worldDir, relDir || 'region');
  const base = path.resolve(worldDir);
  if (dir !== base && !dir.startsWith(base + path.sep)) throw new Error('region 路径逃逸');
  return path.join(dir, name);
}

/** 读取一个 .mca 文件，返回原始 Buffer（带体积上限） */
function readRegion(file) {
  const st = fs.statSync(file);
  if (st.size > MAX_REGION) throw new Error('region 文件过大：' + st.size);
  const buf = fs.readFileSync(file);
  if (buf.length < HEADER) throw new Error('region 文件小于头部长度');
  return buf;
}

/**
 * 列出 region 内所有区块的元信息（不解压 NBT）。
 * 返回 [{ index, cx, cz, offset, sectors, timestamp, length, compression }]
 */
function listChunks(buf, rx, rz) {
  const out = [];
  for (let i = 0; i < CHUNKS_PER_REGION; i++) {
    const entry = buf.readUInt32BE(i * 4);
    const offset = entry >>> 8;
    const sectors = entry & 0xff;
    if (offset === 0 || sectors === 0) continue; // 空槽位
    const dataStart = offset * SECTOR;
    if (dataStart + 5 > buf.length) continue; // 越界，跳过
    const length = buf.readUInt32BE(dataStart); // 含压缩类型字节
    const compression = buf[dataStart + 4];
    const timestamp = buf.readUInt32BE(SECTOR + i * 4);
    out.push({
      index: i,
      cx: rx * 32 + (i % 32),
      cz: rz * 32 + Math.floor(i / 32),
      offset, sectors, timestamp,
      length, compression,
    });
  }
  return out;
}

/** 解压单个区块的字节流为 NBT Buffer */
function decompressChunk(buf, meta) {
  const start = meta.offset * SECTOR + 5;
  const end = start + meta.length - 1; // length 含压缩类型字节，数据区要减 1
  if (end > buf.length) throw new Error('区块数据越界');
  const raw = buf.subarray(start, end);
  if (meta.compression === 1) return zlib.gunzipSync(raw);
  if (meta.compression === 2) return zlib.inflateSync(raw);
  // 3 = uncompressed（非标准但个别实现存在）
  if (meta.compression === 3) return Buffer.from(raw);
  throw new Error('未知区块压缩类型：' + meta.compression);
}

/** 读取单个区块的完整 NBT 文档（复用 nbt-editor.parseDoc） */
function readChunk(buf, meta) {
  if (meta.length > MAX_CHUNK) throw new Error('区块数据过大：' + meta.length);
  const nbtBuf = decompressChunk(buf, meta);
  return nbt.parseDoc(nbtBuf);
}

/** 压缩一个 NBT 文档为区块数据字节（默认 gzip，类型 1） */
function compressChunk(doc, compression = 1) {
  const raw = nbt.serializeDoc(doc);
  let packed;
  if (compression === 2) packed = zlib.deflateSync(raw);
  else if (compression === 3) packed = raw;
  else packed = zlib.gzipSync(raw);
  // 长度 = 压缩数据 + 1（压缩类型字节）
  const len = packed.length + 1;
  const out = Buffer.allocUnsafe(4 + 1 + packed.length);
  out.writeUInt32BE(len, 0);
  out[4] = compression === 2 ? 2 : compression === 3 ? 3 : 1;
  packed.copy(out, 5);
  return out;
}

/**
 * 重写一个 region 文件：把 chunkDocs（Map<index, doc|null>）应用进去。
 * null 表示删除该区块。返回新的 Buffer（未落盘，交由调用方原子写入）。
 * 实现：按 index 升序重排所有保留区块，重新分配 sector，重建头部。
 */
function rebuildRegion(buf, rx, rz, chunkDocs) {
  const metas = listChunks(buf, rx, rz);
  // 收集最终要保留的区块：默认全部保留，chunkDocs 覆盖
  const final = new Map(); // index -> { doc, compression }
  for (const m of metas) final.set(m.index, { doc: readChunk(buf, m), compression: m.compression });
  for (const [idx, doc] of chunkDocs) {
    if (doc === null || doc === undefined) {
      final.delete(idx);
    } else {
      // 保留原压缩类型（3 视为 gzip 重写）
      const old = final.get(idx);
      const comp = old && old.compression === 2 ? 2 : 1;
      final.set(idx, { doc, compression: comp });
    }
  }

  // 按 index 排序，顺序写入数据区
  const indices = Array.from(final.keys()).sort((a, b) => a - b);
  const blocks = []; // { index, payload, sectorOffset, sectors }
  let cursor = 2; // 头部占 2 个 sector；sector 编号从 2 开始（0,1 是头）
  for (const idx of indices) {
    const { doc, compression } = final.get(idx);
    const payload = compressChunk(doc, compression);
    const sectors = Math.ceil(payload.length / SECTOR);
    blocks.push({ index: idx, payload, sectorOffset: cursor, sectors });
    cursor += sectors;
  }

  const out = Buffer.alloc(cursor * SECTOR);
  // 位置表 + 时间戳表
  for (const b of blocks) {
    const entry = (b.sectorOffset << 8) | (b.sectors & 0xff);
    out.writeUInt32BE(entry >>> 0, b.index * 4);
    // 时间戳：保留原值（若存在），否则当前时间
    let ts = 0;
    const oldMeta = metas.find((m) => m.index === b.index);
    ts = oldMeta ? oldMeta.timestamp : Math.floor(Date.now() / 1000);
    out.writeUInt32BE(ts, SECTOR + b.index * 4);
  }
  // 数据区
  for (const b of blocks) {
    const start = b.sectorOffset * SECTOR;
    b.payload.copy(out, start);
    const pad = b.sectors * SECTOR - b.payload.length;
    if (pad > 0) out.fill(0, start + b.payload.length, start + b.payload.length + pad);
  }
  return out;
}

/** 原子写入 region：先写临时文件再 rename，绝不中途覆盖原文件 */
function writeRegionAtomic(file, buf) {
  const tmp = file + '.ncl-tmp-' + process.pid;
  fs.writeFileSync(tmp, buf);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

/** 列出世界某个维度目录下的所有 region 文件 */
function listRegionFiles(worldDir, relDir = 'region') {
  const dir = path.join(worldDir, relDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => REGION_RE.test(n)).map((n) => ({
    name: n,
    path: path.join(dir, n),
    ...(parseRegionName(n) || {}),
  }));
}

module.exports = {
  SECTOR, HEADER, CHUNKS_PER_REGION, REGION_RE,
  regionFileName, parseRegionName, chunkIndex, safeRegionFile,
  readRegion, listChunks, decompressChunk, readChunk, compressChunk,
  rebuildRegion, writeRegionAtomic, listRegionFiles,
};
