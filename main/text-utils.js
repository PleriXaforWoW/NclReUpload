'use strict';

// 通用文本与数据工具集：启动器各处复用的纯函数，无副作用、无外部依赖。

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function stripHtml(s) {
  return String(s == null ? '' : s)
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ').trim();
}

function truncate(s, max, suffix) {
  const str = String(s == null ? '' : s);
  const n = Number(max) || 80;
  if (str.length <= n) return str;
  return str.slice(0, n) + (suffix == null ? '…' : suffix);
}

function safeName(name) {
  // 文件名/实例名清洗：去掉非法字符，保留中英文、数字、空格、常见符号
  return String(name == null ? '' : name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function parseRange(range) {
  // 解析版本范围表达式，返回 { op, version }，如 ">=1.2.3" / "[1.0,2.0)" / "1.4+"
  const s = String(range || '').trim();
  let m = s.match(/^(>=|<=|~|\^|>|<|=)?\s*(.+)$/);
  if (!m) return null;
  const op = m[1] || '=';
  let ver = m[2].trim();
  const bracket = ver.match(/^[\[(]\s*([^,]+)/);
  if (bracket) ver = bracket[1].trim();
  ver = ver.replace(/[+)\]],?.*$/, '').trim();
  return { op, version: ver };
}

function semverCompare(a, b) {
  const pa = String(a || '').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '').split(/[.\-+]/).map((x) => parseInt(x, 10) || 0);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function groupBy(arr, keyFn) {
  const out = Object.create(null);
  for (const item of (Array.isArray(arr) ? arr : [])) {
    const k = String(keyFn(item));
    if (!out[k]) out[k] = [];
    out[k].push(item);
  }
  return out;
}

function uniq(arr) {
  return Array.from(new Set(Array.isArray(arr) ? arr : []));
}

function chunk(arr, size) {
  const n = Math.max(1, parseInt(size, 10) || 1);
  const out = [];
  const a = Array.isArray(arr) ? arr : [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}小时${m}分`;
  if (m) return `${m}分${sec}秒`;
  return `${sec}秒`;
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

function deepClone(obj) {
  if (obj == null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(deepClone);
  const out = {};
  for (const k of Object.keys(obj)) out[k] = deepClone(obj[k]);
  return out;
}

function clamp(n, min, max) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

module.exports = {
  escapeHtml, stripHtml, truncate, safeName, parseRange, semverCompare,
  groupBy, uniq, chunk, formatDuration, formatBytes, deepClone, clamp,
};
