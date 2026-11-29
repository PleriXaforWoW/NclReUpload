'use strict';
/**
 * 账户专属网络通道（1.12.6 引入，1.12.8 修复）
 * 为「登录 / 令牌刷新 / 状态检测 / 皮肤拉取」提供可指定代理的 fetch。
 *
 * 1.12.8 修复两个真问题：
 *  1. 原来硬 require('undici')，但发布包 node_modules 只带 adm-zip →
 *     主进程一启动就报 Cannot find module 'undici'。改为可选加载，缺失时降级。
 *  2. 原来用全局 fetch(url, { dispatcher })，原生 fetch 会忽略 dispatcher，
 *     代理其实不生效。改用 undici 自己的 fetch 才支持该选项。
 * 同时把 undici 打进发布包，保证代理功能可用；降级仅为「漏打包时不崩」的兜底。
 */
let U = null;
let loadError = '';
try { U = require('undici'); } catch (e) { loadError = e && e.message ? e.message : 'undici 不可用'; }

const pool = new Map();

function dispatcherFor(proxy) {
  const p = String(proxy || '').trim();
  if (!p || !U) return undefined;
  if (pool.has(p)) return pool.get(p);
  let d;
  try {
    d = /^socks5?:\/\//i.test(p) ? new U.Agent({ connect: { uri: p } }) : new U.ProxyAgent(p);
  } catch {
    try { d = new U.ProxyAgent(p); } catch { return undefined; }
  }
  pool.set(p, d);
  return d;
}

/**
 * 与全局 fetch 同签名，额外接受第一参数 proxy（字符串或空）。
 * 无代理 / undici 缺失 / 代理初始化失败时回退到原生 fetch，绝不阻断登录。
 */
async function accountFetch(proxy, url, opts) {
  const p = String(proxy || '').trim();
  if (!p || !U) return fetch(url, opts);
  const d = dispatcherFor(p);
  if (!d) return fetch(url, opts);
  const o = { ...(opts || {}) };
  o.dispatcher = d;
  try { return await U.fetch(url, o); }
  catch (e) {
    // 代理通道异常时退回直连，避免整个登录流程因为代理挂掉
    try { await d.close(); } catch {}
    pool.delete(p);
    return fetch(url, opts);
  }
}

function closeAll() {
  for (const d of pool.values()) { try { d.close(); } catch {} }
  pool.clear();
}

/** 供界面/诊断展示当前代理能力状态。 */
function status() {
  return { available: !!U, degraded: !U, error: U ? '' : loadError, pooled: pool.size };
}

module.exports = { accountFetch, dispatcherFor, closeAll, status };
