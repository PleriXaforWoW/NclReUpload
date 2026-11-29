'use strict';
/**
 * 存档 / 世界详情增强（1.12.8）。
 *
 * saves.js 已有 readGzipNbt / worldInfo，但只给名字、版本、修改时间。
 * 本模块补齐：种子、难度、游戏模式、累计游玩时长、世界图标、备份与回滚。
 * NBT 解析直接复用 saves.js，不重复实现解析器。
 */
const fs = require('fs');
const path = require('path');
const saves = require('./saves');

const DIFFICULTY = ['和平', '简单', '普通', '困难'];
const GAMETYPE = ['生存', '创造', '冒险', '旁观'];

function difficultyLabel(n) {
  const i = Number(n);
  return Number.isInteger(i) && i >= 0 && i < DIFFICULTY.length ? DIFFICULTY[i] : '未知';
}
function gameTypeLabel(n) {
  const i = Number(n);
  return Number.isInteger(i) && i >= 0 && i < GAMETYPE.length ? GAMETYPE[i] : '未知';
}
/** NBT 里的 Time 是 ticks（20 tick = 1 秒）；传 unit='ms' 按毫秒计。 */
function formatPlayTime(ticks, unit) {
  const t = Number(ticks) || 0;
  if (t <= 0) return '0 分钟';
  const sec = unit === 'ms' ? Math.floor(t / 1000) : Math.floor(t / 20);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h >= 24) return `${Math.floor(h / 24)} 天 ${h % 24} 小时`;
  if (h) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}

/** 从 NBT data 里提取种子（老版 RandomSeed / 1.16+ WorldGenSettings.seed）。 */
function extractSeed(d) {
  const wgs = d.WorldGenSettings || d.world_gen_settings;
  if (wgs && wgs.seed !== undefined) return String(wgs.seed);
  if (d.RandomSeed !== undefined) return String(d.RandomSeed);
  if (d.randomSeed !== undefined) return String(d.randomSeed);
  return '';
}

/** 纯函数：把 NBT data 归纳为展示字段。 */
function summarizeNbt(d, base) {
  const o = {
    seed: extractSeed(d),
    difficulty: difficultyLabel(d.Difficulty),
    difficultyLocked: !!(d.DifficultyLocked === 1 || d.DifficultyLocked === true),
    gameType: gameTypeLabel(d.GameType),
    allowCommands: !!(d.allowCommands === 1 || d.allowCommands === true),
    hardcore: !!(d.hardcore === 1 || d.hardcore === true),
    playTicks: Number(d.Time || d.time || 0),
    dayTime: Number(d.DayTime || 0),
    lastPlayedNbt: Number(d.LastPlayed || 0),
    spawn: d.SpawnX !== undefined ? [Number(d.SpawnX), Number(d.SpawnY), Number(d.SpawnZ)] : null,
  };
  o.playTimeText = formatPlayTime(o.playTicks);
  o.dayCount = Math.floor(Number(d.Time || 0) / 24000);
  return { ...(base || {}), ...o };
}

/** 读取一个世界目录的完整详情。 */
function worldDetail(dir) {
  const base = saves.worldInfo(dir);
  const out = {
    ...base,
    seed: '', difficulty: '未知', difficultyLocked: false, gameType: '未知',
    allowCommands: false, playTicks: 0, playTimeText: '0 分钟', dayCount: 0,
    spawn: null, icon: '', backups: [],
  };
  const icon = path.join(dir, 'icon.png');
  if (fs.existsSync(icon)) {
    try { out.icon = 'data:image/png;base64,' + fs.readFileSync(icon).toString('base64'); } catch {}
  }
  if (base.hasLevelDat && !base.corrupted) {
    try {
      const nbt = saves.readGzipNbt(path.join(dir, 'level.dat'));
      if (nbt && nbt.data) {
        // 标准 level.dat 字段在根 compound 的 Data 子层，需解包后再归纳。
        const dataRoot = (nbt.data.Data && typeof nbt.data.Data === 'object') ? nbt.data.Data : nbt.data;
        Object.assign(out, summarizeNbt(dataRoot, {}));
      }
    } catch {}
  }
  out.backups = listBackups(dir);
  return out;
}

function listWorldsDetail(gameDir) {
  let names = [];
  try { names = fs.readdirSync(path.join(gameDir, 'saves')); } catch { return []; }
  return names
    .filter((n) => { try { return fs.statSync(path.join(gameDir, 'saves', n)).isDirectory(); } catch { return false; } })
    .map((n) => worldDetail(path.join(gameDir, 'saves', n)))
    .sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
}

/** 备份目录固定在游戏目录 backups/worlds/，不落在存档内部，避免被启动器扫描成世界。 */
function backupRoot(gameDir) { return path.join(gameDir, 'backups', 'worlds'); }

function backupTag(d) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** 同一秒内连续备份也不能互相覆盖：撞名时追加序号。 */
function uniqueBackupName(root, base) {
  let name = base, i = 1;
  while (fs.existsSync(path.join(root, name))) name = `${base}-${i++}`;
  return name;
}

function listBackups(worldDir) {
  const gameDir = path.resolve(path.dirname(path.dirname(worldDir))); // saves/<world> -> gameDir
  const root = backupRoot(gameDir);
  const world = path.basename(worldDir);
  let names = [];
  try { names = fs.readdirSync(root); } catch { return []; }
  return names
    .filter((n) => n.startsWith(world + '@'))
    .map((n) => { try { const st = fs.statSync(path.join(root, n)); return { name: n, dir: path.join(root, n), size: 0, createdAt: st.mtimeMs }; } catch { return null; } })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

function copyDirSync(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dest, e.name);
    if (e.isDirectory()) copyDirSync(s, d);
    else if (e.isFile()) fs.copyFileSync(s, d);
  }
}

/** 备份一个世界，返回备份信息。 */
function backupWorld(worldDir, gameDir) {
  const root = backupRoot(gameDir);
  const name = uniqueBackupName(root, path.basename(worldDir) + '@' + backupTag(new Date()));
  const dest = path.join(root, name);
  if (!fs.existsSync(worldDir)) throw new Error('世界目录不存在');
  copyDirSync(worldDir, dest);
  return { ok: true, name, dir: dest, createdAt: Date.now() };
}

/** 回滚：先把当前世界另存为 pre-rollback，再用备份覆盖（可逆）。 */
function restoreWorld(worldDir, gameDir, backupName) {
  if (!isSafeName(backupName)) throw new Error('备份名非法');
  const src = path.join(backupRoot(gameDir), backupName);
  if (!fs.existsSync(src)) throw new Error('备份不存在');
  const pre = backupWorld(worldDir, gameDir);
  fs.rmSync(worldDir, { recursive: true, force: true });
  copyDirSync(src, worldDir);
  return { ok: true, restoredFrom: backupName, preRollbackBackup: pre.name };
}

function isSafeName(n) {
  return !!n && typeof n === 'string' && !n.includes('..') && !/[\\/]/.test(n) && !path.isAbsolute(n);
}

module.exports = {
  DIFFICULTY, GAMETYPE, difficultyLabel, gameTypeLabel, formatPlayTime,
  extractSeed, summarizeNbt, worldDetail, listWorldsDetail,
  backupRoot, backupTag, uniqueBackupName, listBackups, backupWorld, restoreWorld, isSafeName,
};
