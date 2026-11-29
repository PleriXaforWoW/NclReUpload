'use strict';

// 启动器配置备份与迁移模块。
// 把账户（脱敏）、设置、实例列表、启动器版本等打包成一个可导出的 JSON 快照，
// 支持从快照恢复。纯逻辑：文件读写由 main.js 注入 deps，便于测试。
// 安全约束：导出默认脱敏（去掉 accessToken / refreshToken / password），
// 恢复时做结构白名单校验，防止恶意快照写入任意字段。

const SNAPSHOT_VERSION = 1;

// 允许的顶层字段白名单
const ALLOWED = ['launcherVersion', 'exportedAt', 'settings', 'accounts', 'instances', 'meta'];

function sanitizeAccount(acc, keepTokens) {
  if (!acc || typeof acc !== 'object') return acc;
  const out = {};
  for (const k of Object.keys(acc)) {
    const lower = k.toLowerCase();
    if (!keepTokens && /token|password|secret|code|session/i.test(lower)) continue;
    out[k] = acc[k];
  }
  return out;
}

function buildSnapshot(input, opts = {}) {
  const keepTokens = !!opts.keepTokens;
  const settings = input.settings && typeof input.settings === 'object' ? input.settings : {};
  const accounts = Array.isArray(input.accounts) ? input.accounts.map((a) => sanitizeAccount(a, keepTokens)) : [];
  const instances = Array.isArray(input.instances) ? input.instances.map((i) => {
    if (!i || typeof i !== 'object') return i;
    // 实例只保留描述性字段，不打包完整路径以避免泄露本地目录结构
    const out = {};
    for (const k of ['id', 'name', 'mcVersion', 'loader', 'loaderVersion', 'displayName']) {
      if (i[k] != null) out[k] = i[k];
    }
    return out;
  }) : [];
  const snap = {
    launcherVersion: String(input.launcherVersion || ''),
    exportedAt: new Date().toISOString(),
    settings,
    accounts,
    instances,
    meta: {
      accountCount: accounts.length,
      instanceCount: instances.length,
      sanitized: !keepTokens,
      format: 'ncl-launcher-backup',
    },
  };
  return snap;
}

function serialize(snap) {
  return JSON.stringify(snap, null, 2);
}

// 校验并归一化快照。返回 { ok, data, warnings }
function validate(text) {
  let o;
  try { o = typeof text === 'string' ? JSON.parse(text) : text; }
  catch (e) { return { ok: false, error: '不是合法的 JSON' }; }
  if (!o || typeof o !== 'object') return { ok: false, error: '快照格式错误' };
  const warnings = [];
  const version = Number(o.meta && o.meta.format === 'ncl-launcher-backup' ? SNAPSHOT_VERSION : 0);
  if (!version) warnings.push('缺少 NCL 备份标识，仍尝试按兼容格式恢复');
  const data = {};
  for (const k of ALLOWED) {
    if (Object.prototype.hasOwnProperty.call(o, k)) data[k] = o[k];
  }
  if (data.settings && typeof data.settings !== 'object') { delete data.settings; warnings.push('settings 字段被忽略'); }
  if (!Array.isArray(data.accounts)) { data.accounts = []; warnings.push('accounts 字段被忽略'); }
  if (!Array.isArray(data.instances)) { data.instances = []; warnings.push('instances 字段被忽略'); }
  // 账户字段再做一次结构过滤
  data.accounts = data.accounts.filter((a) => a && typeof a === 'object').map((a) => {
    const out = {};
    for (const k of ['id', 'type', 'name', 'uuid', 'uuidMode', 'customUuid', 'selected', 'skin', 'cape', 'lastUsed']) {
      if (a[k] != null) out[k] = a[k];
    }
    return out;
  });
  if (!data.accounts.length) warnings.push('快照内没有可恢复的账户');
  return { ok: true, data, warnings, version };
}

// 合并恢复：把快照设置合并进当前设置。strategy: 'replace' | 'merge'
function mergeSettings(current, incoming, strategy) {
  const cur = current && typeof current === 'object' ? { ...current } : {};
  if (!incoming || typeof incoming !== 'object') return cur;
  if (strategy === 'replace') return { ...incoming };
  return { ...cur, ...incoming };
}

// 合并账户：按 id 去重，快照覆盖同名同 id 项
function mergeAccounts(current, incoming) {
  const byId = new Map();
  for (const a of (Array.isArray(current) ? current : [])) if (a && a.id) byId.set(a.id, a);
  for (const a of (Array.isArray(incoming) ? incoming : [])) if (a && a.id) byId.set(a.id, a);
  return Array.from(byId.values());
}

function summarize(snap) {
  return {
    launcherVersion: snap.launcherVersion || '',
    exportedAt: snap.exportedAt || '',
    accounts: (snap.accounts || []).length,
    instances: (snap.instances || []).length,
    sanitized: !!(snap.meta && snap.meta.sanitized),
  };
}

module.exports = {
  SNAPSHOT_VERSION, ALLOWED, sanitizeAccount, buildSnapshot, serialize,
  validate, mergeSettings, mergeAccounts, summarize,
};
