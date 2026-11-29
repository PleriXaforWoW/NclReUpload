'use strict';

// 存档洞察模块：统计世界大小、维度/区块分布、玩家数据、潜在损坏文件。
// 纯逻辑：文件枚举与读取由 main.js 通过 deps 注入，便于测试。
// 不修改任何文件，只读分析，保证对存档零风险。

// 解析 level.dat 的简易 NBT 标量提取（不依赖完整 NBT 解析器）。
// 只提取常见的顶层字段用于展示；复杂结构跳过。
function extractLevelScalars(bytes) {
  const out = {};
  if (!bytes || bytes.length < 8) return out;
  try {
    // NBT root 通常是 TAG_Compound(0x0A) + name，这里做宽松扫描：
    // 找形如 8-byte-name 后跟 1-byte type 的已知字段。
    const keys = ['LevelName', 'Time', 'LastPlayed', 'Difficulty', 'version', 'DataVersion', 'allowCommands', 'hardcore'];
    const buf = Buffer.from(bytes);
    for (const key of keys) {
      const kb = Buffer.from(key, 'utf8');
      let idx = -1;
      for (let i = 0; i <= buf.length - kb.length; i++) {
        let ok = true;
        for (let j = 0; j < kb.length; j++) { if (buf[i + j] !== kb[j]) { ok = false; break; } }
        if (ok && i + kb.length + 5 <= buf.length) { idx = i + kb.length; break; }
      }
      if (idx < 0) continue;
      const type = buf[idx];
      if (type === 0x08) { // TAG_String: 2-byte len + chars
        const len = buf.readUInt16BE(idx + 1);
        if (len > 0 && len < 512 && idx + 3 + len <= buf.length) {
          out[key] = buf.slice(idx + 3, idx + 3 + len).toString('utf8');
        }
      } else if (type === 0x03) { // TAG_Int
        if (idx + 5 <= buf.length) out[key] = buf.readInt32BE(idx + 1);
      } else if (type === 0x01) { // TAG_Byte
        out[key] = buf[idx + 1];
      } else if (type === 0x00) { // TAG_End
        out[key] = null;
      }
    }
  } catch (_) {}
  return out;
}

// 分析单个世界目录。deps: listDir(path)->[{name,isDir,size}], stat(path)->{size,mtime}, readBytes(path)
function analyzeWorld(worldPath, deps) {
  const result = {
    path: worldPath, name: '', levelName: '',
    totalBytes: 0, fileCount: 0,
    regions: 0, regionBytes: 0,
    players: 0, playerBytes: 0,
    dimensions: [],
    suspicious: [],
    lastPlayed: null,
    dataVersion: null,
  };
  const entries = deps.listDir ? deps.listDir(worldPath) : [];
  const topDirs = new Set();
  for (const e of entries) {
    result.fileCount++;
    const size = e.size || 0;
    result.totalBytes += size;
    const lower = (e.name || '').toLowerCase();
    if (lower === 'level.dat' && !e.isDir) {
      try {
        const bytes = deps.readBytes(e.path || (worldPath + '/' + e.name));
        const sc = extractLevelScalars(bytes);
        result.levelName = sc.LevelName || '';
        result.name = result.levelName;
        result.lastPlayed = sc.LastPlayed || null;
        result.dataVersion = sc.DataVersion || sc.version || null;
      } catch (_) { result.suspicious.push({ name: 'level.dat', reason: '无法读取' }); }
    } else if (lower === 'playerdata' && e.isDir) {
      try {
        const p = deps.listDir(e.path || (worldPath + '/' + e.name));
        result.players = p.filter((x) => /\.dat$/i.test(x.name)).length;
        result.playerBytes = p.reduce((s, x) => s + (x.size || 0), 0);
      } catch (_) {}
    } else if (e.isDir && /^(region|entities)$/.test(lower)) {
      try {
        const p = deps.listDir(e.path || (worldPath + '/' + e.name));
        const mca = p.filter((x) => /\.mca$/i.test(x.name));
        result.regions += mca.length;
        result.regionBytes += mca.reduce((s, x) => s + (x.size || 0), 0);
        // 空的 .mca（0 字节）通常是损坏或残留
        for (const m of mca) {
          if ((m.size || 0) === 0) result.suspicious.push({ name: `${lower}/${m.name}`, reason: '空的区块文件（0 字节）' });
        }
      } catch (_) {}
    } else if (e.isDir && /^dimensions?$/.test(lower)) {
      topDirs.add(lower);
      try {
        const dims = deps.listDir(e.path || (worldPath + '/' + e.name));
        for (const d of dims) if (d.isDir) result.dimensions.push(d.name);
      } catch (_) {}
    }
  }
  if (!result.name) result.name = worldPath.split(/[\\/]/).pop() || '';
  result.hasLevelDat = entries.some((e) => (e.name || '').toLowerCase() === 'level.dat');
  if (!result.hasLevelDat) result.suspicious.push({ name: 'level.dat', reason: '缺失（不是有效世界目录？）' });
  result.healthy = result.suspicious.length === 0;
  return result;
}

// 分析所有世界。deps: listWorlds(root)->[{name,path}], 以及 analyzeWorld 所需方法
function analyzeAll(root, deps) {
  const worlds = deps.listWorlds ? deps.listWorlds(root) : [];
  const results = worlds.map((w) => analyzeWorld(w.path, deps));
  results.sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  return {
    ok: true, root, count: results.length,
    worlds: results,
    totalBytes: results.reduce((s, w) => s + w.totalBytes, 0),
    totalRegions: results.reduce((s, w) => s + w.regions, 0),
    unhealthy: results.filter((w) => !w.healthy).length,
  };
}

// 人类可读的体积
function humanSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

module.exports = { extractLevelScalars, analyzeWorld, analyzeAll, humanSize };
