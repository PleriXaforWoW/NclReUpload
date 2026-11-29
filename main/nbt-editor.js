'use strict';
/**
 * 内置 NBT 存档编辑器（1.12.9）。
 *
 * 为什么单独写：saves.js 里的 parseNbt 是只读的，且把所有整数压成 Number、
 * Byte_Array 转成 base64、List 丢掉元素类型 —— 信息不足以原样写回。
 * 本模块实现完整 NBT 读写：13 种 tag、Long 用十进制字符串保精度、
 * Compound 用数组保序、List 保留元素类型，可读可写可校验。
 *
 * 安全约束：只操作世界目录内的 .dat 文件；拒绝 .. / 绝对路径 / 符号链接逃逸；
 * 限制文件与节点规模；写盘前复制原始字节做备份；序列化后回读校验再原子替换。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const T = {
  END: 0, BYTE: 1, SHORT: 2, INT: 3, LONG: 4, FLOAT: 5, DOUBLE: 6,
  BYTE_ARRAY: 7, STRING: 8, LIST: 9, COMPOUND: 10, INT_ARRAY: 11, LONG_ARRAY: 12,
};
const TYPE_NAMES = ['End', 'Byte', 'Short', 'Int', 'Long', 'Float', 'Double',
  'ByteArray', 'String', 'List', 'Compound', 'IntArray', 'LongArray'];
const typeName = (t) => TYPE_NAMES[t] || 'Unknown';

const MAX_FILE = 16 * 1024 * 1024;
const MAX_NODES = 200000;
const MAX_DEPTH = 64;
const MAX_STR = 1024 * 1024;
const MAX_ARRAY = 4 * 1024 * 1024;
const INT_RANGES = {
  [T.BYTE]: [-128, 127], [T.SHORT]: [-32768, 32767],
  [T.INT]: [-2147483648, 2147483647],
};

// ---------------------------------------------------------------- 读取
class Reader {
  constructor(buf) { this.b = buf; this.o = 0; this.nodes = 0; }
  need(n) { if (this.o + n > this.b.length) throw new Error('NBT 数据被截断'); }
  u8() { this.need(1); const v = this.b.readUInt8(this.o); this.o += 1; return v; }
  i16() { this.need(2); const v = this.b.readInt16BE(this.o); this.o += 2; return v; }
  i32() { this.need(4); const v = this.b.readInt32BE(this.o); this.o += 4; return v; }
  i64() { this.need(8); const v = this.b.readBigInt64BE(this.o); this.o += 8; return v.toString(); }
  f32() { this.need(4); const v = this.b.readFloatBE(this.o); this.o += 4; return v; }
  f64() { this.need(8); const v = this.b.readDoubleBE(this.o); this.o += 8; return v; }
  str() {
    this.need(2);
    const n = this.b.readUInt16BE(this.o); this.o += 2;
    if (n > MAX_STR) throw new Error('NBT 字符串过长');
    this.need(n);
    const s = this.b.toString('utf8', this.o, this.o + n); this.o += n;
    return s;
  }
  checkArray(n, unit) {
    if (n < 0 || n > MAX_ARRAY || n * unit > MAX_FILE) throw new Error('NBT 数组长度异常');
    this.need(n * unit);
  }
  payload(t, depth) {
    if (++this.nodes > MAX_NODES) throw new Error('NBT 节点数超过上限');
    if (depth > MAX_DEPTH) throw new Error('NBT 嵌套过深');
    switch (t) {
      case T.BYTE: { this.need(1); const v = this.b.readInt8(this.o); this.o += 1; return { t, v }; }
      case T.SHORT: return { t, v: this.i16() };
      case T.INT: return { t, v: this.i32() };
      case T.LONG: return { t, v: this.i64() };
      case T.FLOAT: return { t, v: this.f32() };
      case T.DOUBLE: return { t, v: this.f64() };
      case T.BYTE_ARRAY: {
        const n = this.i32(); this.checkArray(n, 1);
        const v = this.b.toString('base64', this.o, this.o + n); this.o += n;
        return { t, v };
      }
      case T.STRING: return { t, v: this.str() };
      case T.LIST: {
        const et = this.u8();
        const n = this.i32(); this.checkArray(n, 1);
        if (n > 0 && (et === T.END || et > T.LONG_ARRAY)) throw new Error('NBT List 元素类型非法');
        const v = [];
        for (let i = 0; i < n; i++) {
          const node = this.payload(et, depth + 1);
          if (node.t !== et) throw new Error('NBT List 元素类型不一致');
          v.push(node);
        }
        return { t, et, v };
      }
      case T.COMPOUND: {
        const v = [];
        for (;;) {
          const tt = this.u8();
          if (tt === T.END) break;
          const k = this.str();
          v.push({ k, n: this.payload(tt, depth + 1) });
        }
        return { t, v };
      }
      case T.INT_ARRAY: {
        const n = this.i32(); this.checkArray(n, 4);
        const v = []; for (let i = 0; i < n; i++) v.push(this.i32());
        return { t, v };
      }
      case T.LONG_ARRAY: {
        const n = this.i32(); this.checkArray(n, 8);
        const v = []; for (let i = 0; i < n; i++) v.push(this.i64());
        return { t, v };
      }
      default: throw new Error('未知 NBT 类型 ' + t);
    }
  }
}

function parseDoc(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) throw new Error('不是有效的 NBT 数据');
  const r = new Reader(buf);
  const rootType = r.u8();
  if (rootType !== T.COMPOUND) throw new Error('NBT 根节点不是 Compound');
  const rootName = r.str();
  const root = r.payload(T.COMPOUND, 0);
  return { rootName, root };
}

// ---------------------------------------------------------------- 写入
class Writer {
  constructor() { this.parts = []; }
  u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff); this.parts.push(b); }
  i16(v) { const b = Buffer.alloc(2); b.writeInt16BE(v); this.parts.push(b); }
  i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v); this.parts.push(b); }
  i64(v) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v)); this.parts.push(b); }
  f32(v) { const b = Buffer.alloc(4); b.writeFloatBE(v); this.parts.push(b); }
  f64(v) { const b = Buffer.alloc(8); b.writeDoubleBE(v); this.parts.push(b); }
  str(v) {
    const s = Buffer.from(String(v), 'utf8');
    if (s.length > 65535) throw new Error('NBT 键名/字符串超过 65535 字节');
    const h = Buffer.alloc(2); h.writeUInt16BE(s.length);
    this.parts.push(h, s);
  }
  payload(n) {
    switch (n.t) {
      case T.BYTE: return this.u8(Number(n.v) & 0xff);
      case T.SHORT: return this.i16(Number(n.v));
      case T.INT: return this.i32(Number(n.v));
      case T.LONG: return this.i64(n.v);
      case T.FLOAT: return this.f32(Number(n.v));
      case T.DOUBLE: return this.f64(Number(n.v));
      case T.BYTE_ARRAY: {
        const b = Buffer.from(String(n.v || ''), 'base64');
        this.i32(b.length); this.parts.push(b); return;
      }
      case T.STRING: return this.str(n.v);
      case T.LIST: {
        const et = n.v.length ? n.v[0].t : (n.et || T.END);
        this.u8(et); this.i32(n.v.length);
        for (const c of n.v) {
          if (c.t !== et) throw new Error('NBT List 元素类型不一致');
          this.payload(c);
        }
        return;
      }
      case T.COMPOUND:
        for (const e of n.v) { this.u8(e.n.t); this.str(e.k); this.payload(e.n); }
        return this.u8(T.END);
      case T.INT_ARRAY:
        this.i32(n.v.length); for (const x of n.v) this.i32(Number(x)); return;
      case T.LONG_ARRAY:
        this.i32(n.v.length); for (const x of n.v) this.i64(x); return;
      default: throw new Error('未知 NBT 类型 ' + n.t);
    }
  }
  root(doc) {
    this.u8(T.COMPOUND); this.str(doc.rootName || ''); this.payload(doc.root);
    return Buffer.concat(this.parts);
  }
}

function serializeDoc(doc) {
  if (!doc || !doc.root || doc.root.t !== T.COMPOUND) throw new Error('文档根节点必须是 Compound');
  return new Writer().root(doc);
}

/** 规范化后比较结构，用于写盘前后回读校验（忽略 rootName 之外的所有差异） */
function canonical(doc) {
  const walk = (n) => {
    if (n.t === T.COMPOUND) return { t: n.t, v: n.v.map((e) => [e.k, walk(e.n)]) };
    if (n.t === T.LIST) return { t: n.t, et: n.v.length ? n.v[0].t : (n.et || 0), v: n.v.map(walk) };
    if (n.t === T.LONG || n.t === T.LONG_ARRAY) return { t: n.t, v: String(n.v) };
    // FLOAT 以 float32 落盘（writeFloatBE），回读值会被截断（0.1 → 0.10000000149）。
    // 校验时先归一化到 float32，否则合法的小数编辑会被误判为「序列化校验失败」。
    if (n.t === T.FLOAT) return { t: n.t, v: Math.fround(Number(n.v)) };
    return { t: n.t, v: n.v };
  };
  return JSON.stringify({ rootName: doc.rootName || '', root: walk(doc.root) });
}

// ---------------------------------------------------------------- 文件读写
function isGzip(buf) { return buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b; }
function decodeBytes(raw) {
  if (isGzip(raw)) {
    let plain;
    try { plain = zlib.gunzipSync(raw); } catch (e) { throw new Error('gzip 解压失败：' + e.message); }
    if (plain.length > MAX_FILE) throw new Error('解压后 NBT 超过 16MB，拒绝编辑');
    return { plain, compressed: true };
  }
  if (raw.length > MAX_FILE) throw new Error('NBT 文件超过 16MB，拒绝编辑');
  return { plain: raw, compressed: false };
}

/** 路径安全：只允许 rootDir 内的 .dat，禁止绝对路径 / .. / 符号链接逃逸 */
function safeDat(rootDir, rel) {
  if (!rel || typeof rel !== 'string') throw new Error('未指定文件');
  if (path.isAbsolute(rel) || /^[A-Za-z]:[\\/]/.test(rel) || rel.includes('\0')) throw new Error('文件路径非法');
  if (rel.split(/[\\/]/).includes('..')) throw new Error('文件路径越界');
  const norm = path.normalize(rel);
  if (norm.startsWith('..') || path.isAbsolute(norm)) throw new Error('文件路径越界');
  const full = path.resolve(rootDir, norm);
  const root = path.resolve(rootDir) + path.sep;
  if (!full.startsWith(root)) throw new Error('文件路径越界');
  if (!/\.dat$/i.test(full)) throw new Error('只允许编辑 .dat 文件');
  // 已存在的文件：realpath 也必须在目录内（防符号链接逃逸）
  if (fs.existsSync(full)) {
    const realRoot = fs.realpathSync(rootDir) + path.sep;
    const real = fs.realpathSync(full);
    if (!real.startsWith(realRoot)) throw new Error('符号链接指向目录外，拒绝编辑');
  }
  return full;
}

function readDat(file) {
  const raw = fs.readFileSync(file);
  const { plain, compressed } = decodeBytes(raw);
  const doc = parseDoc(plain);
  return {
    doc, compressed, size: raw.length,
    sha256: crypto.createHash('sha256').update(raw).digest('hex'),
  };
}

function backupRoot(gameDir) { return path.join(gameDir, 'backups', 'nbt'); }
function backupTag(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}
function uniqueName(dir, base) {
  let n = base, i = 2;
  while (fs.existsSync(path.join(dir, n))) n = `${base}-${i++}`;
  return n;
}
function backupNameFor(rel) {
  return path.basename(rel).replace(/[^\w.\-]/g, '_') + '@' + backupTag(new Date()) + '.bak';
}
function listBackups(gameDir, rel) {
  const root = backupRoot(gameDir);
  if (!fs.existsSync(root)) return [];
  const stem = path.basename(rel).replace(/[^\w.\-]/g, '_') + '@';
  return fs.readdirSync(root)
    .filter((n) => n.startsWith(stem) && n.endsWith('.bak'))
    .map((n) => {
      const st = fs.statSync(path.join(root, n));
      return { name: n, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/** 写回：备份原始字节 → 序列化 → 回读校验 → 临时文件 → 原子替换 */
function writeDat(file, doc, gameDir, rel) {
  const out = serializeDoc(doc);
  const expect = canonical(doc);
  const reparsed = parseDoc(out);
  if (canonical(reparsed) !== expect) throw new Error('序列化校验失败，已放弃写入');
  const bytes = readDat(file).compressed ? zlib.gzipSync(out, { level: 6 }) : out;
  const raw = fs.readFileSync(file);
  const st = fs.statSync(file);

  const bdir = backupRoot(gameDir);
  fs.mkdirSync(bdir, { recursive: true });
  const bname = uniqueName(bdir, backupNameFor(rel));
  fs.copyFileSync(file, path.join(bdir, bname)); // 备份原始文件字节，不重新编码

  const tmp = path.join(path.dirname(file), '.ncl-nbt-' + crypto.randomBytes(6).toString('hex') + '.tmp');
  try {
    fs.writeFileSync(tmp, bytes, { mode: st.mode });
    // 落盘前再确认临时文件能按预期解析
    if (canonical(readDat(tmp).doc) !== expect) throw new Error('写入内容校验失败');
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
  return { ok: true, backup: bname, oldSize: raw.length, newSize: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}

function restoreDat(gameDir, worldDir, rel, backupName) {
  if (!/^[\w.\-@]+\.bak$/.test(String(backupName || ''))) throw new Error('备份名非法');
  const src = path.join(backupRoot(gameDir), backupName);
  if (!fs.existsSync(src)) throw new Error('备份不存在');
  const dest = safeDat(worldDir, rel);
  const st = fs.statSync(dest);
  // 恢复前先把当前内容也留一份，避免恢复错了没法撤销
  const bdir = backupRoot(gameDir);
  fs.mkdirSync(bdir, { recursive: true });
  const preName = uniqueName(bdir, backupNameFor(rel)).replace(/\.bak$/, '') + '-before-restore.bak';
  fs.copyFileSync(dest, path.join(bdir, preName));
  const tmp = path.join(path.dirname(dest), '.ncl-nbt-restore-' + crypto.randomBytes(6).toString('hex') + '.tmp');
  fs.writeFileSync(tmp, fs.readFileSync(src), { mode: st.mode });
  fs.renameSync(tmp, dest);
  return { ok: true, restoredFrom: backupName, preRestoreBackup: preName };
}

// ---------------------------------------------------------------- 树 / 编辑
function preview(n) {
  switch (n.t) {
    case T.COMPOUND: return `${n.v.length} 项`;
    case T.LIST: return `${n.v.length} 项 · ${typeName(n.v.length ? n.v[0].t : n.et)}`;
    case T.BYTE_ARRAY: return `${Math.floor(String(n.v).length * 3 / 4)} 字节`;
    case T.INT_ARRAY: case T.LONG_ARRAY: return `${n.v.length} 项`;
    case T.STRING: return n.v.length > 80 ? n.v.slice(0, 80) + '…' : n.v;
    default: return String(n.v);
  }
}
function scalar(n) { return n.t !== T.COMPOUND && n.t !== T.LIST; }

/** 生成 UI 树；每个节点带 path 数组，前端据此定位编辑目标 */
function toTree(doc, maxDepth = 8) {
  const walk = (n, k, p, depth) => {
    const node = {
      key: k, path: p, type: n.t, typeName: typeName(n.t),
      value: scalar(n) ? n.v : null, display: preview(n),
      editable: scalar(n), expandable: !scalar(n),
      children: [], truncated: false,
    };
    if (!scalar(n) && depth < maxDepth) {
      if (n.t === T.COMPOUND) node.children = n.v.map((e) => walk(e.n, e.k, p.concat(e.k), depth + 1));
      else node.children = n.v.map((c, i) => walk(c, `[${i}]`, p.concat(i), depth + 1));
    } else if (!scalar(n) && depth >= maxDepth) node.truncated = true;
    return node;
  };
  return walk(doc.root, doc.rootName || '(root)', [], 0);
}

function cloneDoc(doc) { return JSON.parse(JSON.stringify(doc)); }

function locate(root, p) {
  if (!Array.isArray(p)) throw new Error('路径格式错误');
  let node = root, parent = null, key = null;
  for (const seg of p) {
    if (node.t === T.COMPOUND) {
      const k = String(seg);
      const e = node.v.find((x) => x.k === k);
      if (!e) throw new Error('找不到键：' + k);
      parent = node; key = k; node = e.n;
    } else if (node.t === T.LIST) {
      const i = Number(seg);
      if (!Number.isInteger(i) || i < 0 || i >= node.v.length) throw new Error('列表下标越界：' + seg);
      parent = node; key = i; node = node.v[i];
    } else throw new Error('路径指向标量，无法继续深入');
  }
  return { node, parent, key };
}

function coerce(t, input) {
  switch (t) {
    case T.BYTE: case T.SHORT: case T.INT: {
      const n = Number(input);
      if (!Number.isFinite(n) || !Number.isInteger(n)) throw new Error('需要整数');
      const [lo, hi] = INT_RANGES[t];
      if (n < lo || n > hi) throw new Error(`${typeName(t)} 超出范围 ${lo}~${hi}`);
      return n;
    }
    case T.LONG: {
      const s = String(input).trim();
      if (!/^-?\d+$/.test(s)) throw new Error('Long 需要十进制整数字符串');
      return BigInt(s).toString(); // 归一化（去前导零）
    }
    case T.FLOAT: case T.DOUBLE: {
      const n = Number(input);
      if (!Number.isFinite(n)) throw new Error('需要有限数值');
      return n;
    }
    case T.STRING: return String(input);
    case T.BYTE_ARRAY: {
      const s = String(input);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('ByteArray 需要 base64');
      return s;
    }
    case T.INT_ARRAY: {
      const a = Array.isArray(input) ? input : String(input).split(',').map((x) => x.trim()).filter(Boolean);
      return a.map((x) => coerce(T.INT, x));
    }
    case T.LONG_ARRAY: {
      const a = Array.isArray(input) ? input : String(input).split(',').map((x) => x.trim()).filter(Boolean);
      return a.map((x) => coerce(T.LONG, x));
    }
    default: throw new Error(typeName(t) + ' 不能作为标量直接编辑');
  }
}

function defaultNode(t) {
  switch (t) {
    case T.BYTE: case T.SHORT: case T.INT: return { t, v: 0 };
    case T.LONG: return { t, v: '0' };
    case T.FLOAT: case T.DOUBLE: return { t, v: 0 };
    case T.STRING: return { t, v: '' };
    case T.BYTE_ARRAY: return { t, v: '' };
    case T.INT_ARRAY: case T.LONG_ARRAY: return { t, v: [] };
    case T.LIST: return { t, et: T.END, v: [] };
    case T.COMPOUND: return { t, v: [] };
    default: throw new Error('不支持新建该类型');
  }
}

/**
 * 应用编辑列表。每项：{ op, path, value?, key?, newKey?, type? }
 * op: set / add / delete / rename
 * 返回新文档与变更清单，不修改传入对象。
 */
function applyEdits(doc, edits) {
  const next = cloneDoc(doc);
  const changes = [];
  for (const e of (edits || [])) {
    const op = e.op;
    if (op === 'delete' || op === 'set' || op === 'rename') {
      const { node, parent, key } = locate(next.root, e.path);
      if (op === 'set') {
        if (!scalar(node)) throw new Error('只能编辑标量值');
        const old = node.v;
        const v = coerce(node.t, e.value);
        if (String(old) === String(v)) continue;
        node.v = v;
        changes.push({ kind: '改值', path: e.path.join('.'), from: String(old), to: String(v) });
      } else if (op === 'delete') {
        if (!parent) throw new Error('不能删除根节点');
        if (parent.t === T.COMPOUND) parent.v.splice(parent.v.findIndex((x) => x.k === key), 1);
        else parent.v.splice(key, 1);
        changes.push({ kind: '删除', path: e.path.join('.'), from: preview(node), to: '' });
      } else {
        if (!parent || parent.t !== T.COMPOUND) throw new Error('只能在 Compound 内重命名');
        const nk = String(e.newKey || '').trim();
        if (!nk) throw new Error('键名不能为空');
        if (parent.v.some((x) => x.k === nk && x.k !== key)) throw new Error('键名已存在：' + nk);
        const item = parent.v.find((x) => x.k === key);
        item.k = nk;
        changes.push({ kind: '重命名', path: e.path.join('.'), from: String(key), to: nk });
      }
    } else if (op === 'add') {
      const { node } = locate(next.root, e.path);
      const k = String(e.key || '').trim();
      if (!k) throw new Error('键名不能为空');
      const t = Number(e.type);
      let child;
      if (t === T.LIST || t === T.COMPOUND) child = defaultNode(t);
      else if (t >= T.BYTE && t <= T.LONG_ARRAY) {
        child = defaultNode(t);
        if (e.value !== undefined && e.value !== '') child.v = coerce(t, e.value);
      } else throw new Error('不支持的新建类型');
      if (node.t === T.COMPOUND) {
        if (node.v.some((x) => x.k === k)) throw new Error('键名已存在：' + k);
        node.v.push({ k, n: child });
      } else if (node.t === T.LIST) {
        if (node.v.length && node.v[0].t !== t) throw new Error('List 元素类型必须一致：' + typeName(node.v[0].t));
        if (!node.v.length) node.et = t;
        node.v.push(child);
      } else throw new Error('只能向 Compound / List 添加子节点');
      changes.push({ kind: '新增', path: e.path.concat(k).join('.'), from: '', to: preview(child) });
    } else throw new Error('未知操作：' + op);
  }
  return { doc: next, changes };
}

/** 对比两份文档，输出变更清单（最多 200 条） */
function diffDocs(a, b, limit = 200) {
  const out = [];
  const walk = (x, y, p) => {
    if (out.length >= limit) return;
    if (!x || !y || x.t !== y.t) { out.push({ kind: '类型变化', path: p.join('.'), from: x ? typeName(x.t) : '', to: y ? typeName(y.t) : '' }); return; }
    if (x.t === T.COMPOUND) {
      const keys = [...new Set([...x.v.map((e) => e.k), ...y.v.map((e) => e.k)])];
      for (const k of keys) {
        const xe = x.v.find((e) => e.k === k), ye = y.v.find((e) => e.k === k);
        if (!xe) out.push({ kind: '新增', path: p.concat(k).join('.'), from: '', to: preview(ye.n) });
        else if (!ye) out.push({ kind: '删除', path: p.concat(k).join('.'), from: preview(xe.n), to: '' });
        else walk(xe.n, ye.n, p.concat(k));
      }
    } else if (x.t === T.LIST) {
      const n = Math.max(x.v.length, y.v.length);
      for (let i = 0; i < n; i++) {
        if (!x.v[i]) out.push({ kind: '新增', path: p.concat(i).join('.'), from: '', to: preview(y.v[i]) });
        else if (!y.v[i]) out.push({ kind: '删除', path: p.concat(i).join('.'), from: preview(x.v[i]), to: '' });
        else walk(x.v[i], y.v[i], p.concat(i));
      }
    } else if (String(x.v) !== String(y.v)) {
      out.push({ kind: '改值', path: p.join('.'), from: String(x.v), to: String(y.v) });
    }
  };
  walk(a.root, b.root, []);
  return out.slice(0, limit);
}

function stat(doc) {
  let nodes = 0, maxDepth = 0;
  const types = {};
  const walk = (n, d) => {
    nodes++; maxDepth = Math.max(maxDepth, d);
    types[typeName(n.t)] = (types[typeName(n.t)] || 0) + 1;
    if (n.t === T.COMPOUND) n.v.forEach((e) => walk(e.n, d + 1));
    else if (n.t === T.LIST) n.v.forEach((c) => walk(c, d + 1));
  };
  walk(doc.root, 0);
  return { nodes, maxDepth, types, rootName: doc.rootName || '' };
}

// ---------------------------------------------------------------- 快捷字段
const QUICK_LEVEL = [
  { group: '基本', fields: [
    { p: ['Data', 'LevelName'], label: '世界名称', type: T.STRING, hint: '存档列表里显示的名字' },
    { p: ['Data', 'GameType'], label: '游戏模式', type: T.INT, options: [[0, '生存'], [1, '创造'], [2, '冒险'], [3, '旁观']] },
    { p: ['Data', 'Difficulty'], label: '难度', type: T.BYTE, options: [[0, '和平'], [1, '简单'], [2, '普通'], [3, '困难']] },
    { p: ['Data', 'DifficultyLocked'], label: '锁定难度', type: T.BYTE, bool: true },
    { p: ['Data', 'hardcore'], label: '极限模式', type: T.BYTE, bool: true, hint: '开启后死亡将删除世界，谨慎' },
    { p: ['Data', 'allowCommands'], label: '允许作弊', type: T.BYTE, bool: true, hint: '等价游戏内「开启作弊」' },
  ] },
  { group: '世界数据', fields: [
    { p: ['Data', 'RandomSeed'], label: '世界种子（旧版）', type: T.LONG },
    { p: ['Data', 'WorldGenSettings', 'seed'], label: '世界种子（1.16+）', type: T.LONG },
    { p: ['Data', 'Time'], label: '世界总时间 (tick)', type: T.LONG },
    { p: ['Data', 'DayTime'], label: '当天时间 (tick)', type: T.LONG, hint: '0=日出，6000=正午，18000=午夜' },
    { p: ['Data', 'SpawnX'], label: '出生点 X', type: T.INT },
    { p: ['Data', 'SpawnY'], label: '出生点 Y', type: T.INT },
    { p: ['Data', 'SpawnZ'], label: '出生点 Z', type: T.INT },
  ] },
  { group: '天气', fields: [
    { p: ['Data', 'raining'], label: '正在下雨', type: T.BYTE, bool: true },
    { p: ['Data', 'thundering'], label: '正在打雷', type: T.BYTE, bool: true },
    { p: ['Data', 'rainTime'], label: '降雨剩余 (tick)', type: T.INT },
    { p: ['Data', 'thunderTime'], label: '雷暴剩余 (tick)', type: T.INT },
    { p: ['Data', 'clearWeatherTime'], label: '晴朗剩余 (tick)', type: T.INT },
  ] },
];
const QUICK_PLAYER = [
  { group: '状态', fields: [
    { p: ['Health'], label: '生命值', type: T.FLOAT, hint: '20 = 满血' },
    { p: ['foodLevel'], label: '饥饿值', type: T.INT },
    { p: ['foodSaturationLevel'], label: '饱和度', type: T.FLOAT },
    { p: ['XpLevel'], label: '经验等级', type: T.INT },
    { p: ['XpTotal'], label: '总经验', type: T.INT },
    { p: ['playerGameType'], label: '游戏模式', type: T.INT, options: [[0, '生存'], [1, '创造'], [2, '冒险'], [3, '旁观']] },
  ] },
  { group: '能力', fields: [
    { p: ['abilities', 'flying'], label: '正在飞行', type: T.BYTE, bool: true },
    { p: ['abilities', 'mayfly'], label: '允许飞行', type: T.BYTE, bool: true },
    { p: ['abilities', 'invulnerable'], label: '无敌', type: T.BYTE, bool: true },
    { p: ['abilities', 'mayBuild'], label: '允许建造', type: T.BYTE, bool: true },
    { p: ['abilities', 'walkingspeed'], label: '移动速度', type: T.FLOAT },
    { p: ['abilities', 'flySpeed'], label: '飞行速度', type: T.FLOAT },
  ] },
];

function quickFields(doc, rel) {
  const groups = /playerdata/i.test(rel || '') ? QUICK_PLAYER : QUICK_LEVEL;
  return groups.map((g) => ({
    group: g.group,
    fields: g.fields.map((f) => {
      let found = null;
      try { found = locate(doc.root, f.p).node; } catch (_) {}
      return {
        path: f.p, label: f.label, type: f.type, typeName: typeName(f.type),
        options: f.options || null, bool: !!f.bool, hint: f.hint || '',
        actualType: found ? found.t : null,
        missing: !found || !scalar(found), value: found && scalar(found) ? found.v : null,
      };
    }),
  }));
}

// ---------------------------------------------------------------- 游戏规则 + 玩家补充信息（1.12.10）
function ruleKind(v) {
  if (v === 'true' || v === 'false') return 'bool';
  if (/^-?\d+$/.test(v)) return 'int';
  if (/^-?\d*\.\d+$/.test(v)) return 'double';
  return 'string';
}

/**
 * 读取 Data.GameRules（Compound<String>），返回 [{ name, value, kind }]。
 * kind 由字符串值推断，便于前端选合适的输入控件。
 * 存档没有 GameRules 键（极少）时返回空列表。
 */
function gamerules(doc) {
  let gr = null;
  try { gr = locate(doc.root, ['Data', 'GameRules']).node; } catch (_) {}
  if (!gr || gr.t !== T.COMPOUND) return [];
  return gr.v
    .filter((e) => e.n.t === T.STRING)
    .map((e) => ({ name: e.k, value: String(e.n.v), kind: ruleKind(String(e.n.v)) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 玩家数据补充信息（只读展示）：坐标、维度、经验进度、总分。 */
function playerExtra(doc) {
  const out = {};
  try {
    const pos = locate(doc.root, ['Pos']).node;
    if (pos && pos.t === T.LIST) out.pos = pos.v.slice(0, 3).map((n) => (n.t === T.DOUBLE ? n.v : null));
  } catch (_) {}
  try {
    const d = locate(doc.root, ['Dimension']).node;
    if (d && d.t === T.STRING) out.dimension = String(d.v);
  } catch (_) {}
  try {
    const x = locate(doc.root, ['XpP']).node;
    if (x && x.t === T.FLOAT) out.xpP = x.v;
  } catch (_) {}
  try {
    const s = locate(doc.root, ['Score']).node;
    if (s && s.t === T.INT) out.score = s.v;
  } catch (_) {}
  return out;
}

// ---------------------------------------------------------------- 可编辑文件
function listEditableFiles(worldDir) {
  const out = [];
  const add = (rel, group) => {
    try {
      const full = safeDat(worldDir, rel);
      const st = fs.statSync(full);
      if (st.size > MAX_FILE) return;
      const fd = fs.openSync(full, 'r');
      const head = Buffer.alloc(2);
      try { fs.readSync(fd, head, 0, 2, 0); } finally { fs.closeSync(fd); }
      out.push({ rel, group, name: path.basename(rel), size: st.size, mtime: st.mtimeMs, compressed: isGzip(head) });
    } catch (_) {}
  };
  add('level.dat', '主文件');
  if (fs.existsSync(path.join(worldDir, 'level.dat_old'))) add('level.dat_old', '主文件');
  for (const sub of ['playerdata', 'data']) {
    const d = path.join(worldDir, sub);
    if (!fs.existsSync(d)) continue;
    for (const n of fs.readdirSync(d).sort()) {
      if (!/\.dat$/i.test(n)) continue;
      if (out.length > 300) break;
      add(path.join(sub, n).replace(/\\/g, '/'), sub === 'playerdata' ? '玩家数据' : '世界数据');
    }
  }
  return out;
}

module.exports = {
  T, TYPE_NAMES, typeName,
  parseDoc, serializeDoc, canonical, readDat, writeDat, restoreDat,
  safeDat, backupRoot, backupTag, backupNameFor, listBackups,
  cloneDoc, locate, coerce, defaultNode, applyEdits, diffDocs,
  toTree, preview, stat, quickFields, gamerules, playerExtra, listEditableFiles,
  isGzip, decodeBytes,
};
