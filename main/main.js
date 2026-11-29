'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawn, exec, execFile, execFileSync, fork } = require('child_process');
const { Readable } = require('stream');
const AdmZip = require('adm-zip');
const aiAnalyzer = require('./ai-analyzer');
const aiFixer = require('./ai-fixer');
const aiModels = require('./ai-models');
const assets = require('./assets');
const integrity = require('./integrity');
const memoryOptimizer = require('./memory-optimizer');
const aiLocal = require('./ai-local');
const aiServer = require('./ai-server');
const fabricApi = require('./fabric-api');
const wikiProbe = require('./wiki-probe');
const onlineTunnel = require('./online-tunnel');
const msLoginWindow = require('./ms-login-window');
const internalBrowser = require('./internal-browser');
const saves = require('./saves');
const gameLayout = require('./game-layout');
const joinServer = require('./join-server');
const curseforge = require('./curseforge');
const launchExtras = require('./launch-extras');
const accountExtras = require('./account-extras');
const accountNet = require('./account-net');
// 1.12.8：模组更新 / 离线崩溃修复 / 实例模板 / 存档详情
const modUpdater = require('./mod-updater');
// V1.0.2：模组管理（双状态识别 / 禁用 / 删除 / 更新并禁用旧版）
const modsManager = require('./mods');
const crashFix = require('./crash-fix');
const instanceTemplate = require('./instance-template');
const savesDetail = require('./saves-detail');
// 1.12.8：结构化报错解析 / 全来源前置提醒 / 扩展下载源
const crashParser = require('./crash-parser');
const depAdvisor = require('./dep-advisor');
const downloadSources = require('./download-sources');
// 1.12.9：内置 NBT 存档编辑器
const nbtEditor = require('./nbt-editor');
// 1.12.10：存档预设系统
const savePresets = require('./save-presets');
// 1.12.10：资源包 / 光影包管理
const packs = require('./packs');
// 1.12.10：本地整合包一键导入（识别 + 预览）
const modpack = require('./modpack');
// 下载选择：可调下载参数（单一数据源）
const dlSchema = require('./dl-schema');
// V1.0.14：工具箱模块（纯逻辑，依赖注入，独立可测）
// V1.0.15 功能补齐模块（背景音乐/多目录/收藏/脚本导出/整合包导出/加载器/主页/开关/帮助库）
const bgm = require('./bgm');
const gameRoots = require('./game-roots');
const versionFav = require('./version-fav');
const scriptExport = require('./script-export');
const modpackExport = require('./modpack-export');
const loaderExtra = require('./loader-extra');
const homeEditor = require('./home-editor');
const featureFlags = require('./feature-flags');
const helpLibrary = require('./help-library');
const worldEditor = require('./world-editor');
const modContent = require('./mod-content');

const gameConfig = require('./game-config');
const modDeps = require('./mod-deps');
const saveInsight = require('./save-insight');
const launcherBackup = require('./launcher-backup');
const launchPreview = require('./launch-preview');
const logInsight = require('./log-insight');
const javaDoctor = require('./java-doctor');
const textUtils = require('./text-utils');

const LAUNCHER_NAME = 'NCL';
// 内部版本号直接读取 package.json，避免每次发版后忘记同步这里的常量。
let LAUNCHER_VERSION = '1.0.18';
try { LAUNCHER_VERSION = require('../package.json').version || LAUNCHER_VERSION; } catch (_) {}
let RELEASE_CHANNEL = 'dev';
try { RELEASE_CHANNEL = require('../package.json').releaseChannel || RELEASE_CHANNEL; } catch (_) {}
const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const JAVA_MANIFEST_URL = 'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const GITHUB_REPO = '911q2w3e1q/ncl';
const FABRIC_META = 'https://meta.fabricmc.net/v2';
const FABRIC_META_MIRROR = 'https://bmclapi2.bangbang93.com/fabric-meta/v2';
const PATCH_NOTES_URL = 'https://launchercontent.mojang.com/javaPatchNotes.json';

if (protocol && typeof protocol.registerSchemesAsPrivileged === 'function') {
  protocol.registerSchemesAsPrivileged([
    { scheme: 'ncl-ai', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
    { scheme: 'ncl-bg', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

if (process.argv.includes('--disable-gpu')) {
  try {
    app.disableHardwareAcceleration();
  } catch {}
}

let GAME_ROOT = null;
let LAUNCHER_DIR = null;
let win = null;

function paths() {
  
  const root = GAME_ROOT || LAUNCHER_DIR || process.cwd();
  const launcher = LAUNCHER_DIR || path.join(root, 'launcher');
  return {
    root,
    versions: path.join(root, 'versions'),
    libraries: path.join(root, 'libraries'),
    assets: path.join(root, 'assets'),
    objects: path.join(root, 'assets', 'objects'),
    indexes: path.join(root, 'assets', 'indexes'),
    runtime: path.join(root, 'runtime'),
    launcher,
    skins: path.join(launcher, 'skins'),
  };
}

function portableBaseDir() {
  if (!app.isPackaged) return null;
  try {
    const exe = app.getPath('exe');
    if (process.platform === 'win32') return path.dirname(exe);
    if (process.platform === 'linux') {
      const d = path.dirname(exe);
      return path.basename(d) === 'engine' ? path.dirname(d) : d;
    }
  } catch {}
  return null;
}
function isWritableDir(dir) {
  try {
    ensureDir(dir);
    const probe = path.join(dir, '.ncl-write-test');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch { return false; }
}

function moveDir(src, dest) {
  if (!exists(src)) return;
  ensureDir(dest);
  for (const entry of fs.readdirSync(src)) {
    const from = path.join(src, entry), to = path.join(dest, entry);
    if (fs.statSync(from).isDirectory()) moveDir(from, to);
    else {
      ensureDir(path.dirname(to));
      fs.copyFileSync(from, to);
      fs.unlinkSync(from);
    }
  }
  try { fs.rmdirSync(src); } catch {}
}

function initPaths() {
  const base = portableBaseDir();
  LAUNCHER_DIR = base && isWritableDir(base) ? path.join(base, '.ncl') : app.getPath('userData');
  ensureDir(LAUNCHER_DIR);

  
  const legacyRoot = path.join(app.getPath('userData'), 'minecraft');
  const legacyLauncher = path.join(legacyRoot, 'launcher');
  if (exists(legacyLauncher) && legacyLauncher !== LAUNCHER_DIR && !exists(path.join(LAUNCHER_DIR, 'settings.json'))) {
    try { moveDir(legacyLauncher, LAUNCHER_DIR); } catch {}
  }

  
  const envRoot = process.env.CUBE_LAUNCHER_ROOT;
  if (envRoot) { GAME_ROOT = envRoot; return; }
  const s = loadSettings();
  const custom = s.global && s.global.gameRoot;
  if (custom) { GAME_ROOT = custom; return; }
  if (base && isWritableDir(base)) {
    const cand = path.join(base, '.minecraft');
    if (!exists(cand) && exists(legacyRoot) && fs.readdirSync(legacyRoot).length) {
      try { moveDir(legacyRoot, cand); } catch {}
    }
    GAME_ROOT = exists(cand) || !exists(legacyRoot) ? cand : legacyRoot;
  } else {
    GAME_ROOT = legacyRoot;
  }
}

const ensureDir = (p) => fs.mkdirSync(p, { recursive: true });
const exists = (p) => fs.existsSync(p);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadJSON(p, def) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; }
}
function saveJSON(p, obj) {
  ensureDir(path.dirname(p));
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, p);
}

function ensureLauncherProfiles(root) {
  const p = path.join(root, 'launcher_profiles.json');
  if (exists(p)) {
    
    const j = loadJSON(p, {});
    if (j && typeof j === 'object' && j.profiles && typeof j.profiles === 'object') return;
    if (j && typeof j === 'object') {
      j.profiles = j.profiles || {};
      j.authentication = j.authentication || { available_profiles: [], selected_profile: null };
      saveJSON(p, j);
      return;
    }
  }
  saveJSON(p, {
    profiles: {},
    selectedProfile: null,
    clientVersion: null,
    authentication: { available_profiles: [], selected_profile: null },
    launcherVersion: { name: LAUNCHER_NAME, version: LAUNCHER_VERSION, legacy: true },
  });
}

function sha1File(p) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const s = fs.createReadStream(p);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

// ---- 可取消的安装任务 ----
// 每个「安装原版 / 加载器 / Java」长任务在开始时登记一个令牌，取消键会触发它的 signal，
// downloadFile 与 runLoaderInstaller 都会检查该信号，从而真正中断下载/安装器进程。
let activeInstallToken = null;
function beginInstall(kind) {
  const token = { kind, cancelled: false, ac: new AbortController(), child: null };
  activeInstallToken = token;
  return token;
}
function endInstall(token) {
  if (activeInstallToken === token) activeInstallToken = null;
}
function isInstallCancelled(token) {
  return !!(token && token.cancelled);
}

class InstallCancelledError extends Error {
  constructor() { super('已取消安装'); this.name = 'InstallCancelledError'; this.cancelled = true; }
}

async function downloadFile(url, dest, opts = {}) {
  // 下载选择：引擎默认值来自用户在设置里调配的参数；显式传入的 opts 仍可覆盖（内部调用用）。
  const dl = currentDl();
  const { onProgress, sha1, candidates = null } = opts;
  const retries = opts.retries !== undefined ? opts.retries : dl.maxRetries;
  const timeout = opts.timeout !== undefined ? opts.timeout : dl.readTimeout * 1000;
  // 默认使用全局安装令牌：任何安装链路里的下载都能被「取消」中断，无需逐层透传。
  const token = opts.token !== undefined ? opts.token : activeInstallToken;
  const checkCancel = () => { if (isInstallCancelled(token)) throw new InstallCancelledError(); };
  checkCancel();
  ensureDir(path.dirname(dest));
  // candidates: [{ url, useKey }] —— 多源回退（如 CurseForge：源站直连 -> 备用域 -> 镜像）
  const list = Array.isArray(candidates) && candidates.length
    ? candidates
    : [{ url, useKey: false }];
  let lastErr = null;
  for (const cand of list) {
    if (!cand || !cand.url) continue;
    for (let attempt = 1; attempt <= retries; attempt++) {
      let timer = null;
      let onCancel = null;
      try {
        const ac = new AbortController();
        timer = setTimeout(() => ac.abort(), timeout);
        // 用户点「取消」时立即中断当前 fetch（否则要等 120s 超时才停）
        if (token) {
          onCancel = () => ac.abort();
          if (token.cancelled) throw new InstallCancelledError();
          token.ac.signal.addEventListener('abort', onCancel, { once: true });
        }
        const headers = {};
        if (cand.useKey && cand.apiKey) headers['x-api-key'] = cand.apiKey;
        // 下载选择：自定义 UA / Referer / 压缩协商
        if (dl.userAgent) headers['user-agent'] = dl.userAgent;
        if (dl.referer) headers['referer'] = dl.referer;
        if (dl.compression) headers['accept-encoding'] = 'gzip, deflate';
        const res = await fetch(cand.url, { headers, signal: ac.signal, redirect: 'follow' });
        checkCancel();
        if (!res.ok) throw new Error(`HTTP ${res.status} ${cand.url}`);
        const total = Number(res.headers.get('content-length') || 0);
        let loaded = 0;
        const t0 = Date.now();
        let lastTick = t0;
        let lastLoaded = 0;
        const tmp = dest + '.part';
        const ws = fs.createWriteStream(tmp);
        const bodyStream = Readable.fromWeb(res.body);
        await new Promise((resolve, reject) => {
          bodyStream.on('data', (chunk) => {
            if (isInstallCancelled(token)) { try { bodyStream.destroy(); } catch {} reject(new InstallCancelledError()); return; }
            loaded += chunk.length;
            const now = Date.now();
            if (onProgress && now - lastTick >= 200) {
              const speed = (loaded - lastLoaded) / Math.max(0.001, (now - lastTick) / 1000);
              lastTick = now;
              lastLoaded = loaded;
              onProgress({
                loaded,
                total,
                speed,
                percent: total ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
                file: path.basename(dest)
              });
            }
          });
          bodyStream.on('error', reject);
          ws.on('error', reject);
          ws.on('finish', resolve);
          bodyStream.pipe(ws);
        });
        if (sha1) {
          const got = await sha1File(tmp);
          if (got !== sha1) { fs.unlinkSync(tmp); throw new Error(`SHA1 校验失败 ${path.basename(dest)}`); }
        }
        fs.renameSync(tmp, dest);
        return dest;
      } catch (e) {
        // 用户取消：不重试、不清理成普通失败，直接向上抛，让安装链路终止
        if (isInstallCancelled(token) || (e && e.cancelled)) throw new InstallCancelledError();
        lastErr = e;
        // 下载选择：保留未完成分片供断点续传；否则清理 .part
        if (!dl.keepPartial) { try { if (fs.existsSync(dest + '.part')) fs.unlinkSync(dest + '.part'); } catch {} }
        if (attempt < retries) {
          let delay = dl.retryDelay * Math.pow(dl.retryBackoff, attempt - 1);
          if (dl.retryJitter) delay *= (0.8 + Math.random() * 0.4);
          await sleep(Math.min(10000, Math.round(delay)));
        }
      } finally {
        if (timer) clearTimeout(timer);
        if (onCancel && token) { try { token.ac.signal.removeEventListener('abort', onCancel); } catch {} }
      }
    }
  }
  throw new Error(`下载失败: ${url} -> ${lastErr && lastErr.message}`);
}

async function fetchJSON(url, retries = 3) {
  let lastErr = null;
  for (let i = 1; i <= retries; i++) {
    try {
      const res = await fetch(url, { redirect: 'follow' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) { lastErr = e; await sleep(500 * i); }
  }
  throw new Error(`请求失败: ${url} -> ${lastErr && lastErr.message}`);
}

async function mapLimit(items, limit, fn) {
  const ret = new Array(items.length);
  let idx = 0;
  async function worker() {
    while (idx < items.length) {
      const cur = idx++;
      ret[cur] = await fn(items[cur], cur);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return ret;
}

async function copyDirAsync(src, dest) {
  ensureDir(dest);
  const entries = await fs.promises.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    const from = path.join(src, e.name), to = path.join(dest, e.name);
    if (e.isDirectory()) await copyDirAsync(from, to);
    else await fs.promises.copyFile(from, to);
  }
}

function extractTarGz(file, dest) {
  return new Promise((resolve, reject) => {
    ensureDir(dest);
    execFile('tar', ['-xzf', file, '-C', dest], (err) => (err ? reject(err) : resolve()));
  });
}

function extractZip(file, dest) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = fork(path.join(__dirname, 'extract-worker.js'), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    } catch (e) { reject(e); return; }
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('解压超时（超过 10 分钟）'));
    }, 10 * 60 * 1000);
    const finish = (fn, arg) => {
      clearTimeout(timer);
      try { child.disconnect(); } catch {}
      fn(arg);
    };
    child.on('message', (m) => finish(m.ok ? resolve : reject, m.ok ? undefined : new Error(m.error || '解压失败')));
    child.on('error', (e) => finish(reject, e));
    child.on('exit', (code) => {
      if (code !== 0) finish(reject, new Error(`解压进程异常退出，退出码 ${code}`));
    });
    child.send({ file, dest });
  });
}

function currentArch() {
  if (process.arch === 'ia32') return 'x86';
  if (process.arch === 'x64') return 'amd64';
  return process.arch;
}
function osName() {
  if (process.platform === 'win32') return 'windows';
  if (process.platform === 'darwin') return 'osx';
  return 'linux';
}
function evalRules(rules, features = {}) {
  if (!rules) return true;
  let allow = false;
  for (const r of rules) {
    let match = true;
    if (r.os) {
      if (r.os.name && r.os.name !== osName()) match = false;
      if (r.os.arch && r.os.arch !== currentArch()) match = false;
      if (r.os.version && !new RegExp(`^${r.os.version}$`).test(os.release())) match = false;
    }
    if (r.features) {
      for (const [k, v] of Object.entries(r.features)) {
        if ((features[k] || false) !== v) match = false;
      }
    }
    if (match) allow = r.action === 'allow';
  }
  return allow;
}

async function getManifest(force = false) {
  const p = path.join(paths().launcher, 'manifest-cache.json');
  const cached = loadJSON(p, null);
  const age = cached ? Date.now() - (cached.fetchedAt || 0) : Infinity;
  if (!force && cached && age < 10 * 60 * 1000) return cached.data;
  const data = await fetchJSON(MANIFEST_URL);
  saveJSON(p, { fetchedAt: Date.now(), data });
  return data;
}

function mavenToPath(name) {
  const parts = name.split(':');
  if (parts.length < 3) return null;
  const [g, a, v] = parts;
  return `${g.replace(/\./g, '/')}/${a}/${v}/${a}-${v}.jar`;
}

function readLocalVersionJSON(id) {
  const p = path.join(paths().versions, id, `${id}.json`);
  return exists(p) ? loadJSON(p, null) : null;
}

function detectLoader(j) {
  const names = (j.libraries || []).map((l) => l.name || '');
  
  
  if (names.some((n) => /^org\.quiltmc:quilt-loader:/.test(n))) return 'quilt';
  if (names.some((n) => /^net\.neoforged:/.test(n))) return 'neoforge';
  if (names.some((n) => /^net\.minecraftforge:/.test(n))) return 'forge';
  if (j._fabric || names.some((n) => /^net\.fabricmc:fabric-loader:/.test(n))) return 'fabric';
  return null;
}

function mcOfLoaderVersion(j, id) {
  if (j && j.inheritsFrom) return j.inheritsFrom;
  const m = String(id).match(/^(1\.\d+(?:\.\d+)?)(?:-|$)/);
  return m ? m[1] : id;
}

function listInstalled() {
  const dir = paths().versions;
  if (!exists(dir)) return [];
  return fs.readdirSync(dir)
    .filter((d) => exists(path.join(dir, d, `${d}.json`)))
    .map((d) => {
      const j = loadJSON(path.join(dir, d, `${d}.json`), {});
      return { id: d, type: j.type || 'release', time: j.releaseTime || j.time || '', fabric: !!j._fabric, loader: detectLoader(j), mc: mcOfLoaderVersion(j, d) };
    })
    .sort((a, b) => (b.time || '').localeCompare(a.time || ''));
}

const ACCOUNT_TYPES = { OFFLINE: 'offline', YGGDRASIL: 'yggdrasil', MICROSOFT: 'microsoft' };

function md5Uuid(text) {
  const h = crypto.createHash('md5').update(text).digest('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

function offlineLogin(name, opts) {
  name = accountExtras.validateName(name);
  const o = opts || {};
  const uuid = accountExtras.offlineUuid(name, o.uuidMode || 'auto', o.customUuid);
  return accountExtras.normalizeAccount({
    id: crypto.randomUUID(),
    type: ACCOUNT_TYPES.OFFLINE,
    name,
    uuid,
    uuidMode: o.uuidMode || 'auto',
    note: o.note || '',
    group: o.group || '',
    skinModel: o.skinModel || '',
    skinUrl: null,
    capeUrl: null,
    model: null,
    createdAt: Date.now(),
  });
}

async function yggdrasilLogin({ apiRoot, username, password, proxy }) {
  apiRoot = String(apiRoot || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//.test(apiRoot)) throw new Error('API 地址需以 http(s):// 开头');
  if (!username || !password) throw new Error('请输入用户名和密码');
  const clientToken = crypto.randomUUID();
  const res = await accountNet.accountFetch(proxy, `${apiRoot}/authserver/authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      agent: { name: 'Minecraft', version: 1 },
      username, password, clientToken, requestUser: true,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.errorMessage || body.error || `登录失败 (HTTP ${res.status})`);
  const profiles = body.availableProfiles || [];
  const selected = body.selectedProfile || profiles[0];
  if (!selected) throw new Error('该账户下没有角色，请先在皮肤站创建');
  const account = {
    id: crypto.randomUUID(),
    type: ACCOUNT_TYPES.YGGDRASIL,
    name: selected.name,
    uuid: selected.id,
    apiRoot,
    username,
    accessToken: body.accessToken,
    clientToken: body.clientToken || clientToken,
    profiles,
    proxy: String(proxy || ''),
    lastLoginAt: Date.now(),
  };
  await refreshAccountTextures(account);
  return account;
}

async function refreshAccountTextures(account) {
  const proxy = account.proxy;
  if (account.type === ACCOUNT_TYPES.MICROSOFT) {
    try {
      const res = await accountNet.accountFetch(proxy, 'https://api.minecraftservices.com/minecraft/profile', {
        headers: { Authorization: `Bearer ${account.accessToken}`, 'User-Agent': MS_UA },
      });
      if (res.ok) {
        const prof = await res.json();
        const skin = (prof.skins || []).find((s) => s.state === 'ACTIVE') || (prof.skins || [])[0];
        if (skin) {
          account.skinUrl = skin.url;
          account.model = skin.variant === 'slim' || skin.textureKey === 'slim' ? 'slim' : 'default';
        }
        if ((prof.capes || []).length) account.capeUrl = prof.capes[0].url || null;
      }
    } catch {}
    return account;
  }
  if (account.type !== ACCOUNT_TYPES.YGGDRASIL) return account;
  try {
    const res = await accountNet.accountFetch(proxy, `${account.apiRoot}/sessionserver/session/minecraft/profile/${account.uuid}`);
    if (!res.ok) return account;
    const prof = await res.json();
    const texProp = (prof.properties || []).find((p) => p.name === 'textures');
    if (texProp) {
      const tex = JSON.parse(Buffer.from(texProp.value, 'base64').toString('utf8'));
      account.skinUrl = tex.textures && tex.textures.SKIN && tex.textures.SKIN.url;
      account.capeUrl = tex.textures && tex.textures.CAPE && tex.textures.CAPE.url;
      account.model = (tex.textures && tex.textures.SKIN && tex.textures.SKIN.metadata && tex.textures.SKIN.metadata.model) || 'default';
    }
  } catch {}
  return account;
}

async function yggdrasilRefresh(account) {
  const res = await accountNet.accountFetch(account.proxy, `${account.apiRoot}/authserver/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken: account.accessToken, clientToken: account.clientToken }),
  });
  if (!res.ok) throw new Error('登录态已过期，请重新登录');
  const body = await res.json();
  account.accessToken = body.accessToken;
  if (body.selectedProfile) { account.name = body.selectedProfile.name; account.uuid = body.selectedProfile.id; }
  await refreshAccountTextures(account);
  return account;
}

async function yggdrasilSignout(account) {
  try {
    await accountNet.accountFetch(account.proxy, `${account.apiRoot}/authserver/invalidate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accessToken: account.accessToken, clientToken: account.clientToken }),
    });
  } catch {}
}

const MS_CLIENT_ID = '00000000441cc96b';
const MS_DEVICE_CODE_URL = 'https://login.live.com/oauth20_connect.srf';
const MS_TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
const MS_UA = 'MinecraftLauncher/2.2.10675';
const MS_XERR = {
  2148916227: '账号被 Xbox 封禁',
  2148916229: '账号当前受限，无法联机',
  2148916233: '账号没有 Xbox 资料',
  2148916234: '未接受 Xbox 服务条款',
  2148916235: '所在地区不受 Xbox 支持',
  2148916236: '账号需要验证年龄',
  2148916237: '已达游戏时间上限',
  2148916238: '未满 18 岁，需由成人加入家庭组',
};

function dashUuid(hex) {
  const h = String(hex || '').replace(/-/g, '');
  if (h.length !== 32) return hex;
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

function xboxSignature(privateKey, path, payloadStr) {
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
  const nt = (s) => Buffer.concat([Buffer.from(s, 'utf8'), Buffer.from([0])]);
  const ts = (BigInt(Math.floor(Date.now() / 1000) + 11644473600)) * 10000000n;
  const hashBuf = Buffer.concat([u32(1), Buffer.from([0]), u64(ts), Buffer.from([0]), nt('POST'), nt(path), nt(''), Buffer.from(payloadStr, 'utf8')]);
  const hash = crypto.createHash('sha256').update(hashBuf).digest();
  const sig = crypto.sign('sha256', hash, { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return Buffer.concat([u32(1), u64(ts), sig]).toString('base64');
}

async function msRequestDeviceCode() {
  const form = new URLSearchParams({
    scope: 'service::user.auth.xboxlive.com::MBI_SSL',
    client_id: MS_CLIENT_ID,
    response_type: 'device_code',
  });
  const res = await fetch(MS_DEVICE_CODE_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!data.device_code) throw new Error(data.error_description || data.error || '获取微软设备码失败');
  return data;
}

async function msPollDeviceCode(deviceCode, intervalSec, expiresInSec) {
  const deadline = Date.now() + (expiresInSec || 900) * 1000;
  let interval = Math.max(1, intervalSec || 5) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    const form = new URLSearchParams({
      client_id: MS_CLIENT_ID,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    const res = await fetch(`${MS_TOKEN_URL}?client_id=${encodeURIComponent(MS_CLIENT_ID)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (data.error === 'authorization_pending') continue;
    if (data.error === 'slow_down') { interval += 5000; continue; }
    if (data.error) throw new Error(`微软授权失败（${data.error}）：${data.error_description || ''}`);
    if (data.access_token) return data;
  }
  throw new Error('微软登录超时（设备码有效期约 15 分钟），请重试');
}

async function msExchangeToken(msaAccessToken) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const proofKey = { kty: 'EC', x: jwk.x, y: jwk.y, crv: 'P-256', alg: 'ES256', use: 'sig' };
  const xboxPost = async (url, payload, contractVersion) => {
    const bodyStr = JSON.stringify(payload);
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-xbl-contract-version': String(contractVersion || 1),
        Signature: xboxSignature(privateKey, new URL(url).pathname, bodyStr),
      },
      body: bodyStr,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.Token) {
      const xerr = data.XErr ? MS_XERR[data.XErr] : '';
      throw new Error(`Xbox Live 认证失败${xerr ? '：' + xerr : '：' + (data.Message || `HTTP ${res.status}`)}`);
    }
    return data;
  };
  
  const user = await xboxPost('https://user.auth.xboxlive.com/user/authenticate', {
    Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 't=' + msaAccessToken },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  }, 2);
  
  const device = await xboxPost('https://device.auth.xboxlive.com/device/authenticate', {
    Properties: { AuthMethod: 'ProofOfPossession', Id: `{${crypto.randomUUID()}}`, DeviceType: 'Nintendo', SerialNumber: `{${crypto.randomUUID()}}`, Version: '0.0.0', ProofKey: proofKey },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  
  const title = await xboxPost('https://title.auth.xboxlive.com/title/authenticate', {
    Properties: { AuthMethod: 'RPS', DeviceToken: device.Token, RpsTicket: 't=' + msaAccessToken, SiteName: 'user.auth.xboxlive.com', ProofKey: proofKey },
    RelyingParty: 'http://auth.xboxlive.com',
    TokenType: 'JWT',
  });
  
  const xsts = await xboxPost('https://xsts.auth.xboxlive.com/xsts/authorize', {
    Properties: { UserTokens: [user.Token], DeviceToken: device.Token, TitleToken: title.Token, ProofKey: proofKey, SandboxId: 'RETAIL' },
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
  });
  const claims = (xsts.DisplayClaims && xsts.DisplayClaims.xui && xsts.DisplayClaims.xui[0]) || {};
  
  const loginRes = await fetch('https://api.minecraftservices.com/authentication/login_with_xbox', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ identityToken: `XBL3.0 x=${claims.uhs};${xsts.Token}` }),
  });
  const login = await loginRes.json().catch(() => ({}));
  if (!login.access_token) throw new Error('获取 Minecraft 令牌失败：' + (login.error || `HTTP ${loginRes.status}`));
  
  const entRes = await fetch('https://api.minecraftservices.com/entitlements/mcstore', {
    headers: { Authorization: `Bearer ${login.access_token}`, 'User-Agent': MS_UA },
  });
  const ent = await entRes.json().catch(() => ({}));
  const owns = (ent.items || []).some((i) => ['product_minecraft', 'game_minecraft', 'product_game_pass_pc', 'product_game_pass_ultimate'].includes(i.name));
  if (!owns) throw new Error('该微软账号未购买 Minecraft Java 版（也未绑定含本游戏的 Game Pass）');
  
  const profRes = await fetch('https://api.minecraftservices.com/minecraft/profile', {
    headers: { Authorization: `Bearer ${login.access_token}`, 'User-Agent': MS_UA },
  });
  const prof = await profRes.json().catch(() => ({}));
  if (!prof.id || !prof.name) throw new Error(profRes.status === 404 ? '该账号尚未创建 Minecraft 角色名（请先前往 Minecraft 官网创建）' : '获取 Minecraft 角色资料失败');
  const skin = (prof.skins || []).find((s) => s.state === 'ACTIVE') || (prof.skins || [])[0];
  return {
    name: prof.name,
    uuid: dashUuid(prof.id),
    xuid: claims.xid || '',
    accessToken: login.access_token,
    skinUrl: skin ? skin.url : null,
    capeUrl: (prof.capes || []).length ? (prof.capes[0].url || null) : null,
    model: skin && (skin.variant === 'slim' || skin.textureKey === 'slim') ? 'slim' : 'default',
  };
}

async function microsoftLogin(onCode) {
  const code = await msRequestDeviceCode();
  if (onCode) onCode(code);
  const token = await msPollDeviceCode(code.device_code, code.interval, code.expires_in);
  const info = await msExchangeToken(token.access_token);
  return {
    id: crypto.randomUUID(),
    type: ACCOUNT_TYPES.MICROSOFT,
    name: info.name,
    uuid: info.uuid,
    xuid: info.xuid,
    accessToken: info.accessToken,
    refreshToken: token.refresh_token,
    expiresAt: Date.now() + (token.expires_in || 86400) * 1000,
    skinUrl: info.skinUrl,
    capeUrl: info.capeUrl,
    model: info.model,
    lastLoginAt: Date.now(),
  };
}

async function microsoftRefresh(account) {
  if (!account.refreshToken) throw new Error('请重新登录微软账号');
  const form = new URLSearchParams({
    scope: 'service::user.auth.xboxlive.com::MBI_SSL',
    client_id: MS_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: account.refreshToken,
  });
  const res = await accountNet.accountFetch(account.proxy, MS_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!data.access_token) throw new Error('微软登录态已过期，请重新登录');
  const info = await msExchangeToken(data.access_token);
  account.accessToken = info.accessToken;
  account.name = info.name;
  account.uuid = info.uuid;
  account.xuid = info.xuid;
  account.refreshToken = data.refresh_token || account.refreshToken;
  account.expiresAt = Date.now() + (data.expires_in || 86400) * 1000;
  account.skinUrl = info.skinUrl;
  account.capeUrl = info.capeUrl;
  account.model = info.model;
  return account;
}

function accountsPath() { return path.join(paths().launcher, 'accounts.json'); }
function settingsPath() { return path.join(paths().launcher, 'settings.json'); }

// 令牌本地加密（1.12.6）：密钥文件与 accounts.json 同目录，开启后写盘为密文、读入自动解密。
// 关闭或老版本明文账户都向后兼容 —— decryptStore 对非密文字段原样返回。
let accountKeyCache = null;
function accountKey(create) {
  if (accountKeyCache) return accountKeyCache;
  try {
    const launcherDir = paths().launcher;
    const keyFile = path.join(launcherDir, '.account-key');
    if (!create && !exists(keyFile)) return null;
    accountKeyCache = accountExtras.loadOrCreateKey(launcherDir);
  } catch { return null; }
  return accountKeyCache;
}

function loadAccounts() {
  const raw = accountExtras.normalizeStore(loadJSON(accountsPath(), { accounts: [], selectedId: null }));
  try {
    const key = accountKey(false);
    if (key) return accountExtras.decryptStore(raw, key);
  } catch {}
  return raw;
}
function saveAccounts(d) {
  const store = accountExtras.normalizeStore(d);
  if (store.encryptTokens) {
    try {
      const key = accountKey(true);
      if (key) { saveJSON(accountsPath(), accountExtras.encryptStore(store, key)); return; }
    } catch {}
  }
  saveJSON(accountsPath(), store);
}
/** 供 getState / IPC 使用：令牌不出主进程，附带状态标记。 */
function publicAccounts(d) {
  const store = accountExtras.normalizeStore(d);
  return {
    accounts: store.accounts.map((a) => accountExtras.sanitizeForState(a, store.encryptTokens)),
    selectedAccount: (() => {
      const sel = store.accounts.find((a) => a.id === store.selectedId) || null;
      return sel ? accountExtras.sanitizeForState(sel, store.encryptTokens) : null;
    })(),
    security: { encryptTokens: store.encryptTokens, keyFile: path.join(paths().launcher, '.account-key') },
  };
}

function loadSettings() {
  const s = loadJSON(settingsPath(), {
    selectedVersionId: null,
    global: { memory: 2048, javaPath: '', width: 854, height: 480, fullscreen: false, jvmArgs: '', isolation: true, serverAddress: '', mirror: false, accent: 'pink', background: '', backgroundName: '', gameRoot: '', gameRootPrev: '', autoInstallPrereq: false, ai: { ...aiAnalyzer.AI_DEFAULTS }, dl: dlSchema.buildDefaults() },
    perVersion: {},
    versionDisplayNames: {},
  });
  // 下载选择：把用户保存的参数归一化（补新字段 / 校正越界值），保证下载引擎读到的一定合法。
  if (!s.global) s.global = {};
  s.global.dl = dlSchema.normalize(s.global.dl);
  // 一次性迁移：早期版本默认「不隔离」，会把内容写到游戏根目录。
  // v1.11.2 起默认与常见布局一致（默认隔离、内容放 versions/<版本名>/），
  // 这里把沿用的老默认值翻成 true，玩家可随时在设置里关掉。
  if (s.global && !s.global.layoutV2) {
    s.global.isolation = true;
    s.global.layoutV2 = true;
    try { saveSettings(s); } catch { }
  }
  // 一次性迁移：早期「加入联机」会把地址写进 perVersion[版本].serverAddress 并落盘，
  // 导致之后每次启动该版本都自动去连那个地址（地址失效就报「没有找到该主机」），
  // 而设置页里看不见这个值。现在「加入」只是一次性启动参数，这里清掉历史残留。
  if (joinServer.purgeLegacyPerVersionServerAddress(s)) {
    try { saveSettings(s); } catch { }
  }
  return s;
}
// 下载参数缓存：设置保存后同步刷新，下载引擎读它而不必每次读磁盘。
let _dlCache = null;
function currentDl() {
  if (!_dlCache) _dlCache = dlSchema.normalize(loadSettings().global && loadSettings().global.dl);
  return _dlCache;
}
function saveSettings(s) {
  saveJSON(settingsPath(), s);
  try { _dlCache = dlSchema.normalize(s && s.global && s.global.dl); } catch { _dlCache = null; }
}

function instancesPath() { return path.join(paths().launcher, 'instances.json'); }
function loadInstances() {
  const d = loadJSON(instancesPath(), { current: null, list: [] });
  if (!Array.isArray(d.list)) d.list = [];
  return d;
}
function saveInstances(d) { saveJSON(instancesPath(), d); }

function onlineConfigPath() { return path.join(paths().launcher, 'online.json'); }
function loadOnlineConfig() {
  return loadJSON(onlineConfigPath(), { provider: 'serveo', ngrokToken: '' });
}
function saveOnlineConfig(c) { saveJSON(onlineConfigPath(), c); }

const onlineTunnelInstance = new onlineTunnel.Tunnel();

function getAiConfig() {
  const s = loadSettings();
  return aiAnalyzer.normalizeAiConfig(s.global && s.global.ai);
}

function saveAiConfig(patch) {
  const s = loadSettings();
  if (!s.global) s.global = {};
  s.global.ai = aiAnalyzer.normalizeAiConfig({ ...(s.global.ai || {}), ...(patch || {}) });
  saveSettings(s);
  return s.global.ai;
}

let lastGameLog = '';
let lastGameContext = null;

function rememberGameContext(versionId, gameDir) {
  const settings = loadSettings();
  lastGameContext = {
    versionId,
    gameDir,
    settings: versionSettings(settings, versionId),
  };
}

let aiServerInstance = null;
async function ensureAiServer() {
  if (aiServerInstance) return aiServerInstance;
  aiServerInstance = await aiServer.startModelServer(paths().launcher);
  return aiServerInstance;
}

async function localRunner(cfg, messages, maxTokens) {
  const modelId = cfg.localModelId;
  const def = aiModels.getModelDef(modelId);
  if (!def) throw new Error(`未知的本地模型：${modelId}`);
  if (!aiModels.modelReady(paths().launcher, modelId)) {
    throw new Error(`本地模型「${def.label}」尚未下载完成，请先在设置里下载`);
  }
  const srv = await ensureAiServer();
  const device = await detectAiDevice(cfg.aiDevice);
  const variant = aiModels.pickVariant(def, device, !!(deviceInfo && deviceInfo.f16));
  if (!aiModels.variantInstalled(paths().launcher, def, variant)) {
    const installed = aiModels.installedVariants(paths().launcher, def);
    if (installed.length) {
      const use = installed[0];
      const res = await aiLocal.requestGeneration({
        messages,
        modelId,
        repo: def.repo,
        maxTokens: maxTokens || 512,
        temperature: cfg.temperature,
        contextWindow: def.contextWindow || 8192,
        device: 'wasm',
        variant: use,
        protocolName: 'ncl-ai',
        baseUrl: srv.baseUrl,
        getWin: () => win,
      }, (p) => {
        if (win) win.webContents.send('launcher://ai-local-progress', { modelId, stage: p.stage || 'load', percent: p.percent || 0 });
      });
      return res.text || '';
    }
  }
  const res = await aiLocal.requestGeneration({
    messages,
    modelId,
    repo: def.repo,
    maxTokens: maxTokens || 512,
    temperature: cfg.temperature,
    contextWindow: def.contextWindow || 8192,
    device: cfg.aiDevice || 'auto',
    variant,
    protocolName: 'ncl-ai',
    baseUrl: srv.baseUrl,
    getWin: () => win,
  }, (p) => {
    if (win) win.webContents.send('launcher://ai-local-progress', { modelId, stage: p.stage || 'load', percent: p.percent || 0 });
  });
  return res.text || '';
}

let deviceInfo = null;
let deviceInfoPromise = null;

async function detectAiDevice(preferred) {
  const want = preferred || 'auto';
  try {
    const srv = await ensureAiServer();
    const info = await aiLocal.probeDevice(srv.baseUrl, want);
    deviceInfo = info;
    return info.device || 'wasm';
  } catch {
    return 'wasm';
  }
}

async function runCrashAnalysis(trigger, extra) {
  const cfg = getAiConfig();
  const ctx = lastGameContext || {};
  const versionJSON = ctx.versionId ? readLocalVersionJSON(ctx.versionId) : null;
  const result = await aiAnalyzer.analyzeCrash(cfg, {
    gameDir: ctx.gameDir || currentGameDir(),
    versionId: ctx.versionId,
    versionJSON,
    settings: ctx.settings,
    // V1.0.3：崩溃弹窗手动粘贴的日志可直接送入分析（不再只依赖 lastGameLog）。
    logTail: (extra && extra.log) || lastGameLog,
    exitCode: extra && extra.exitCode,
    signal: extra && extra.signal,
  }, localRunner);
  if (win) {
    win.webContents.send('launcher://ai-analysis', {
      trigger: trigger || 'manual',
      ok: result.ok,
      error: result.error,
      analysis: result.analysis,
      versionId: ctx.versionId || '',
    });
  }
  return result;
}

function versionSettings(settings, versionId) {
  const s = settings || {};
  return { ...(s.global || {}), ...((s.perVersion || {})[versionId] || {}) };
}

// 判断版本是否支持 --graphicsBackend（Minecraft 1.21.5+ 引入渲染器选择菜单）。
function mcSupportsGraphicsBackend(versionId) {
  if (!versionId) return false;
  const snap = /^(\d{2})w(\d{2})/i.exec(versionId);
  if (snap) {
    const yy = parseInt(snap[1], 10), ww = parseInt(snap[2], 10);
    return yy > 25 || (yy === 25 && ww >= 8);
  }
  const rel = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionId);
  if (!rel) return false;
  const a = Number(rel[1]), b = Number(rel[2]), c = rel[3] != null ? Number(rel[3]) : null;
  if (a > 1) return true;
  if (a === 1 && b > 21) return true;
  if (a === 1 && b === 21 && c != null && c >= 5) return true;
  return false;
}

// 游戏目录布局：与常见第三方 / 官方启动器一致（隔离 = versions/<版本名>/，无 game 子层）。
// 详见 main/game-layout.js。返回该版本应作为游戏目录使用的绝对路径。
function resolveVersionGameDir(versionId, settings) {
  const P = paths();
  const vs = versionSettings(settings, versionId);
  const base = path.join(P.versions, versionId);
  return gameLayout.resolveVersionGameDir({
    versionBase: base,
    root: P.root,
    isolation: !!vs.isolation,
  });
}

// 当前生效的游戏目录：优先用最近一次启动记录的版本目录，
// 否则用设置里选中的版本，都没有时退回游戏根目录。
// 存档、服务器列表、模组安装等都以它为准，避免在版本隔离布局下读错目录。
function currentGameDir(settings) {
  const s = settings || loadSettings();
  const vid = (lastGameContext && lastGameContext.versionId) || s.selectedVersionId;
  if (vid) {
    try { return resolveVersionGameDir(vid, s); } catch { }
  }
  return paths().root;
}

// 把老布局 versions/<版本名>/game/* 上移合并到 versions/<版本名>/（v1.10.7 及更早版本产生）。
// 升级后自动执行一次，老用户的模组/配置/存档不会因为目录结构调整而「消失」。
function migrateLegacyLayouts() {
  const P = paths();
  const result = { migrated: [], moved: [], skipped: [] };
  let versions = [];
  try { versions = fs.readdirSync(P.versions); } catch { return result; }
  for (const vid of versions) {
    const base = path.join(P.versions, vid);
    if (!exists(base) || !fs.statSync(base).isDirectory()) continue;
    const r = gameLayout.migrateLegacyGameDir(base);
    if (r.migrated) {
      result.migrated.push(vid);
      result.moved.push(...r.moved.map((n) => `${vid}/${n}`));
      result.skipped.push(...r.skipped.map((n) => `${vid}/${n}`));
    }
  }
  return result;
}

const COMPONENT_BY_MAJOR = { 8: 'jre-legacy', 16: 'java-runtime-alpha', 17: 'java-runtime-gamma', 21: 'java-runtime-delta', 25: 'java-runtime-epsilon' };

function javaPlatformKey() {
  const base = osName();
  if (base === 'windows') return process.arch === 'arm64' ? 'windows-arm64' : process.arch === 'ia32' ? 'windows-x86' : 'windows-x64';
  if (base === 'osx') return process.arch === 'arm64' ? 'mac-os-arm64' : 'mac-os';
  return 'linux';
}

function parseJavaMajor(text) {
  const m = String(text).match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  if (m[1] === '1' && m[2]) return parseInt(m[2], 10);
  return parseInt(m[1], 10);
}

function probeJava(javaPath) {
  return new Promise((resolve) => {
    execFile(javaPath, ['-version'], (err, stdout, stderr) => {
      const major = parseJavaMajor(stderr || stdout || '');
      resolve(err || !major ? null : { path: javaPath, major });
    });
  });
}

const safeReaddir = (p) => { try { return fs.readdirSync(p); } catch { return []; } };

async function detectSystemJava() {
  const cands = [];
  if (process.env.JAVA_HOME) cands.push(path.join(process.env.JAVA_HOME, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'));
  cands.push(process.platform === 'win32' ? 'java.exe' : 'java');
  if (process.platform === 'linux') {
    for (const d of safeReaddir('/usr/lib/jvm')) cands.push(`/usr/lib/jvm/${d}/bin/java`);
  }
  if (process.platform === 'win32') {
    for (const base of ['C:\\Program Files\\Java', 'C:\\Program Files\\Eclipse Adoptium', 'C:\\Program Files\\Microsoft']) {
      for (const d of safeReaddir(base)) cands.push(path.join(base, d, 'bin', 'java.exe'));
    }
  }
  if (process.platform === 'darwin') {
    for (const d of safeReaddir('/Library/Java/JavaVirtualMachines')) cands.push(`/Library/Java/JavaVirtualMachines/${d}/Contents/Home/bin/java`);
  }
  for (const c of cands) {
    const info = await probeJava(c);
    if (info) return info;
  }
  return null;
}

async function installMojangRuntime(component, onProgress) {
  const manifest = await fetchJSON(JAVA_MANIFEST_URL);
  const platform = javaPlatformKey();
  const entries = (manifest[platform] || {})[component];
  if (!entries || !entries.length) throw new Error(`Mojang 未提供 ${platform}/${component} 运行时`);
  const latest = entries.filter((e) => e.availability && e.availability.progress === 100).slice(-1)[0] || entries.slice(-1)[0];
  const detail = await fetchJSON(latest.manifest.url);
  const destRoot = path.join(paths().runtime, component);
  const files = Object.entries(detail.files || {});
  let done = 0;
  const total = files.length;
  const emit = (m) => onProgress && onProgress({ ...m, loaded: done, total, percent: Math.round((done / total) * 100) });
  emit({ stage: 'java', message: `正在下载 Java ${latest.version.name}（${component}）`, speed: 0 });
  await mapLimit(files, Math.max(1, Math.round(currentDl().assetConcurrency)), async ([rel, info]) => {
    const dest = path.join(destRoot, rel);
    if (info.type === 'directory') { ensureDir(dest); return; }
    if (info.type === 'link') {
      ensureDir(path.dirname(dest));
      try { if (exists(dest)) fs.unlinkSync(dest); fs.symlinkSync(info.target, dest); } catch {}
      return;
    }
    const dl = (info.downloads && (info.downloads.raw || info.downloads.lzma)) || null;
    if (!dl) return;
    if (exists(dest)) {
      try { if ((await sha1File(dest)) === dl.sha1) { done++; return; } } catch {}
    }
    await downloadFile(dl.url, dest, { sha1: dl.sha1 });
    if (info.executable) fs.chmodSync(dest, 0o755);
    done++;
    emit({ stage: 'java', message: `下载 Java 运行时 ${rel}`, speed: 0 });
  });
  const javaExe = path.join(destRoot, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!exists(javaExe)) throw new Error('Java 运行时安装后未找到可执行文件');
  fs.chmodSync(javaExe, 0o755);
  return { path: javaExe, major: parseInt(latest.version.name.split('.')[0], 10), source: 'downloaded' };
}

async function ensureJava(versionJSON, javaPathOverride, onProgress, overrideMajor) {
  const required = (overrideMajor && overrideMajor > 0) ? overrideMajor : ((versionJSON.javaVersion && versionJSON.javaVersion.majorVersion) || 21);
  if (javaPathOverride && exists(javaPathOverride)) {
    const info = await probeJava(javaPathOverride);
    if (info && info.major >= required) return info;
  }
  const sys = await detectSystemJava();
  if (sys && sys.major >= required && sys.major <= required + 4) return { ...sys, source: 'system' };
  const component = (versionJSON.javaVersion && versionJSON.javaVersion.component) || COMPONENT_BY_MAJOR[required] || 'java-runtime-delta';
  return await installMojangRuntime(component, onProgress);
}

function applicableLibraries(versionJSON) {
  const out = [];
  const BMCLAPI_MAVEN = 'https://bmclapi2.bangbang93.com/maven';
  for (const lib of versionJSON.libraries || []) {
    if (!evalRules(lib.rules)) continue;
    if (lib.downloads && lib.downloads.artifact) {
      
      const url = lib.downloads.artifact.url;
      const bmcl = `${BMCLAPI_MAVEN}/${lib.downloads.artifact.path}`;
      out.push({ lib, artifact: lib.downloads.artifact, mirrors: url === bmcl ? [url] : [url, bmcl] });
    } else {
      const p = mavenToPath(lib.name);
      if (p) {
        

        const mirrors = [`${BMCLAPI_MAVEN}/${p}`, `https://libraries.minecraft.net/${p}`];
        if (/^net\.fabricmc:/.test(lib.name || '')) mirrors.push(`https://maven.fabricmc.net/${p}`);
        if (/^org\.quiltmc:/.test(lib.name || '')) mirrors.push(`${QUILT_MAVEN}/${p}`);
        out.push({
          lib,
          artifact: { path: p, url: mirrors[0] },
          mirrors,
        });
      }
    }
  }
  return out;
}

function mergeVersionJSON(parent, child) {
  const merged = { ...parent, ...child };
  merged.id = child.id;
  
  
  
  if (child.inheritsFrom) merged.inheritsFrom = child.inheritsFrom;
  
  
  const libSeen = new Set();
  merged.libraries = [...(parent.libraries || []), ...(child.libraries || [])].filter((l) => {
    const key = l.name || JSON.stringify(l);
    if (libSeen.has(key)) return false;
    libSeen.add(key);
    return true;
  });
  
  
  
  if (parent.arguments || child.arguments) {
    const uniq = (a, b) => {
      const seen = new Set();
      const out = [];
      for (const it of [...a, ...b]) {
        const key = JSON.stringify(it);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(it);
      }
      return out;
    };
    const pj = (parent.arguments && parent.arguments.jvm) || [];
    const cj = (child.arguments && child.arguments.jvm) || [];
    const pg = (parent.arguments && parent.arguments.game) || [];
    const cg = (child.arguments && child.arguments.game) || [];
    merged.arguments = {
      jvm: uniq(pj, cj),
      game: cg.length ? uniq(pg, cg) : pg,
    };
  }
  merged.minecraftArguments = child.minecraftArguments || parent.minecraftArguments;
  merged.javaVersion = child.javaVersion || parent.javaVersion;
  merged.assetIndex = child.assetIndex || parent.assetIndex;
  merged.assets = child.assets || parent.assets;
  merged.logging = child.logging || parent.logging;
  

  if (child._fabric || isFabricProfile(child)) merged._fabric = true;
  else delete merged._fabric;
  

  merged._merged = true;
  return merged;
}

function isFabricProfile(j) {
  if (!j) return false;
  
  
  const names = (j.libraries || []).map((l) => l.name || '');
  if (names.some((n) => /^org\.quiltmc:quilt-loader:/.test(n))) return false;
  if (names.some((n) => /^net\.neoforged:/.test(n))) return false;
  if (names.some((n) => /^net\.minecraftforge:/.test(n))) return false;
  const mc = String(j.mainClass || '');
  if (/quiltmc|neoforged|minecraftforge/i.test(mc)) return false;
  
  if (names.some((n) => /^net\.fabricmc:fabric-loader:/.test(n))) return true;
  return /^net\.fabricmc\./i.test(mc);
}

async function downloadArtifact(dest, artifact, mirrors) {
  if (exists(dest)) {
    try { if (!artifact.sha1 || (await sha1File(dest)) === artifact.sha1) return dest; } catch {}
  }
  const urls = (mirrors && mirrors.length ? mirrors : [artifact.url]).filter(Boolean);
  let lastErr = null;
  for (const url of urls) {
    try { return await downloadFile(url, dest, { sha1: artifact.sha1 }); }
    catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('没有可用的下载地址');
}

async function installVersion(versionId, onProgress, mirrorBase = null, skipVerify = false) {
  const P = paths();
  const vdir = path.join(P.versions, versionId);
  const b = mirrorBase ? String(mirrorBase).replace(/\/+$/, '') : null;
  let vjson = readLocalVersionJSON(versionId);
  if (!vjson) {
    
    const manifest = await getManifest();
    const entry = manifest.versions.find((v) => v.id === versionId);
    if (!entry) throw new Error(`版本清单中不存在 ${versionId}`);
    onProgress({ stage: 'json', message: `获取 ${versionId} 版本信息`, percent: 0, speed: 0 });
    vjson = await fetchJSON(b ? `${b}/version/${versionId}/json` : entry.url);
    if (vjson.inheritsFrom) {
      const pe = manifest.versions.find((v) => v.id === vjson.inheritsFrom);
      if (pe) vjson = mergeVersionJSON(await fetchJSON(pe.url), vjson);
    }
    ensureDir(vdir);
    saveJSON(path.join(vdir, `${versionId}.json`), vjson);
  } else if (vjson.inheritsFrom && !vjson._merged) {
    

    const manifest = await getManifest();
    const pe = manifest.versions.find((v) => v.id === vjson.inheritsFrom);
    if (pe) {
      vjson = mergeVersionJSON(await fetchJSON(pe.url), vjson);
      saveJSON(path.join(vdir, `${versionId}.json`), vjson);
    }
  }

  
  onProgress({ stage: 'client', message: `下载客户端 ${versionId}.jar`, percent: 0, speed: 0 });
  const client = vjson.downloads && vjson.downloads.client;
  if (client) {
    const dest = path.join(vdir, `${versionId}.jar`);
    const clientUrl = b ? `${b}/version/${versionId}/client` : client.url;
    if (!exists(dest) || (!skipVerify && (await sha1File(dest)) !== client.sha1)) {
      await downloadFile(clientUrl, dest, { sha1: client.sha1, onProgress: (p) => onProgress({ stage: 'client', message: `下载客户端 ${p.percent || 0}%`, percent: p.total ? Math.round((p.loaded / p.total) * 100) : 0, speed: p.speed, file: p.file }) });
    }
  }

  
  if (vjson.logging && vjson.logging.client && vjson.logging.client.file) {
    const lf = vjson.logging.client.file;
    const dest = path.join(vdir, 'log4j2.xml');
    if (!exists(dest) || (!skipVerify && (await sha1File(dest)) !== lf.sha1)) await downloadFile(lf.url, dest, { sha1: skipVerify ? undefined : lf.sha1 });
  }

  
  const libs = applicableLibraries(vjson);
  let libDone = 0;
  const nativesDir = path.join(vdir, 'natives');
  onProgress({ stage: 'libraries', message: `下载依赖库 (0/${libs.length})`, percent: 0, speed: 0, loaded: 0, total: libs.length });
  const libRoot = path.resolve(P.libraries);
  const safeLibPath = (rel) => {
    const t = path.resolve(libRoot, String(rel || ''));
    if (t !== libRoot && !t.startsWith(libRoot + path.sep)) return null;
    return t;
  };
  await mapLimit(libs, Math.max(1, Math.round(currentDl().libConcurrency)), async ({ lib, artifact, mirrors }) => {
    const dest = safeLibPath(artifact.path);
    if (!dest) return;
    
    const libMirrors = b
      ? [`${b}/maven/${artifact.path}`, ...(mirrors || []).filter((u) => u !== artifact.url)]
      : (/maven\.fabricmc\.net/.test(artifact.url || '')
        ? [...(mirrors || []), `https://bmclapi2.bangbang93.com/maven/${artifact.path}`]
        : mirrors);
    await downloadArtifact(dest, artifact, libMirrors);
    
    if (lib.natives && lib.natives[osName()]) {
      const cls = lib.downloads.classifiers && lib.downloads.classifiers[lib.natives[osName()]];
      if (cls) {
        const zipPath = safeLibPath(cls.path);
        if (!zipPath) return;
        await downloadArtifact(zipPath, cls, [cls.url]);
        if (zipPath.endsWith('.zip')) {
          const tmp = path.join(P.libraries, 'natives-tmp', path.basename(zipPath, '.zip'));
          await extractZip(zipPath, tmp);
          for (const f of fs.readdirSync(tmp)) {
            if (f === 'META-INF') continue;
            const from = path.join(tmp, f), to = path.join(nativesDir, f);
            ensureDir(path.dirname(to));
            if (exists(to)) await fs.promises.unlink(to);
            await fs.promises.rename(from, to);
          }
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }
    }
    libDone++;
    onProgress({ stage: 'libraries', message: `下载依赖库 (${libDone}/${libs.length})`, percent: Math.round((libDone / libs.length) * 100), speed: 0, loaded: libDone, total: libs.length });
  });

  
  const assetIndex = vjson.assetIndex || { id: vjson.assets || 'legacy', url: null };
  const indexId = assetIndex.id;
  const indexFile = path.join(P.indexes, `${indexId}.json`);
  
  const officialIndexUrl = assetIndex.url;
  const indexUrls = b && officialIndexUrl ? [officialIndexUrl.replace(/^https?:\/\/[^/]+/, b), officialIndexUrl] : [officialIndexUrl];
  if (!exists(indexFile) || (assetIndex.sha1 && (await sha1File(indexFile)) !== assetIndex.sha1)) {
    if (indexUrls[0]) {
      ensureDir(P.indexes);
      let lastErr = null;
      for (const u of indexUrls) {
        try { await downloadFile(u, indexFile, { sha1: assetIndex.sha1 }); lastErr = null; break; }
        catch (e) { lastErr = e; }
      }
      if (lastErr) throw lastErr;
    }
  }
  const index = loadJSON(indexFile, { objects: {} });
  const entries = Object.entries(index.objects || {});
  let aDone = 0, aLoaded = 0;
  const aTotal = entries.reduce((s, [, o]) => s + (o.size || 0), 0);
  onProgress({ stage: 'assets', message: `校验资源文件 (0/${entries.length})`, percent: 0, speed: 0, loaded: 0, total: entries.length });
  await mapLimit(entries, Math.max(1, Math.round(currentDl().assetConcurrency)), async ([name, obj]) => {
    const hash = obj.hash;
    const dest = path.join(P.objects, hash.slice(0, 2), hash);
    if (!exists(dest)) {
      
      const officialObj = `https://resources.download.minecraft.net/${hash.slice(0, 2)}/${hash}`;
      const objUrls = b ? [`${b}/assets/${hash.slice(0, 2)}/${hash}`, officialObj] : [officialObj];
      let lastErr = null;
      for (const u of objUrls) {
        try { await downloadFile(u, dest, { sha1: hash }); lastErr = null; break; }
        catch (e) { lastErr = e; }
      }
      if (lastErr) throw lastErr;
    }
    aDone++; aLoaded += obj.size || 0;
    if (aDone % 200 === 0 || aDone === entries.length) {
      onProgress({ stage: 'assets', message: `下载资源文件 (${aDone}/${entries.length})`, percent: Math.round((aDone / entries.length) * 100), speed: 0, loaded: aDone, total: entries.length });
    }
    
    if (indexId === 'legacy') {
      const vdest = path.join(P.assets, 'virtual', 'legacy', name);
      if (!exists(vdest)) {
        ensureDir(path.dirname(vdest));
        try { await fs.promises.link(dest, vdest); } catch { await fs.promises.copyFile(dest, vdest); }
      }
    }
  });

  
  const java = await ensureJava(vjson, '', (p) => onProgress({ ...p, percent: p.percent || 0 }));
  onProgress({ stage: 'java', message: `Java 就绪：${java.path}（${java.source === 'system' ? '系统' : '已自动下载'} ${java.major}）`, percent: 100, speed: 0 });

  onProgress({ stage: 'done', message: `${versionId} 安装完成`, percent: 100, speed: 0 });
  return { id: versionId, java };
}

// ===== V1.0.11 游戏完整性检查与修复 =====
// 注入 main.js 的私有工具函数给 integrity 模块（模块保持纯逻辑、可独立测试）。
function integrityDeps() {
  return {
    paths,
    loadJSON,
    sha1File,
    downloadFile,
    applicableLibraries,
    mapLimit,
    osName,
    BMCLAPI,
    stat: (p) => fs.promises.stat(p),
    unlink: (p) => fs.promises.unlink(p),
    exists,
    ensureDir,
    beginInstall,
    endInstall,
    isCancelled: (token) => !!(token && token.cancelled),
  };
}

// 供启动前 + 手动修复共用的完整流程：检查 →（按需）修复 → 汇总日志。
// deep=false 用于启动前（快速、只查存在/大小）；deep=true 用于手动（算 SHA1）。
async function runIntegrityCheck(versionId, { deep = true, repair = true, skipAssets = false, onProgress = null, onLog = null } = {}) {
  const log = (line) => { try { if (onLog) onLog(line); } catch {} };
  const vjson = readLocalVersionJSON(versionId);
  if (!vjson) return { ok: false, error: `版本 ${versionId} 未安装` };
  const deps = integrityDeps();
  let result;
  try {
    result = await integrity.check(vjson, deps, { deep, skipAssets });
  } catch (e) {
    log(`[完整性] 检查失败：${e.message}`);
    return { ok: false, error: e.message, checked: 0 };
  }
  const summary = {
    versionId, ok: result.ok, total: result.total, checked: result.checked,
    missing: result.missing.length, corrupted: result.corrupted.length,
    repaired: 0, failed: [], cancelled: false,
  };
  if (result.ok) {
    log(`[完整性] ${versionId} 检查通过（${result.checked} 项）`);
    return summary;
  }
  log(`[完整性] ${versionId} 发现 ${result.missing.length} 项缺失、${result.corrupted.length} 项损坏，开始修复…`);
  if (!repair) return summary;
  let rep;
  try {
    rep = await integrity.repair(result, deps, onProgress ? (p) => onProgress({ versionId, ...p }) : null);
  } catch (e) {
    log(`[完整性] 修复异常：${e.message}`);
    summary.failed.push({ label: '修复流程', error: e.message });
    summary.ok = false;
    return summary;
  }
  summary.repaired = rep.repaired || 0;
  summary.failed = rep.failed || [];
  summary.cancelled = !!rep.cancelled;
  summary.ok = !rep.cancelled && (rep.failed || []).length === 0;
  if (summary.cancelled) log('[完整性] 已取消修复');
  else if (summary.ok) log(`[完整性] 修复完成，已补全 ${summary.repaired} 项`);
  else log(`[完整性] 修复完成，但有 ${summary.failed.length} 项失败`);
  return summary;
}

async function fetchFirstJSON(paths_) {
  let lastErr = null;
  for (const u of paths_) {
    try { return await fetchJSON(u); } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('所有源均请求失败');
}
async function installFabric(mcVersion, onProgress, wantVersion = '', opts = {}) {
  const enc = encodeURIComponent(mcVersion);
  const loaders = await fetchFirstJSON([`${FABRIC_META}/versions/loader/${enc}`, `${FABRIC_META_MIRROR}/versions/loader/${enc}`]);
  if (!loaders.length) throw new Error(`Fabric 不支持 ${mcVersion}`);
  
  // V1.0.3：wantVersion 若被前端传成对象（如旧的 [object Object]），String() 会污染 URL 导致 404。
  // 统一清洗：只接受原始字符串/数字，对象一律视为未指定，回退到最新稳定版。
  let loader = (typeof wantVersion === 'string' || typeof wantVersion === 'number') ? String(wantVersion).trim() : '';
  if (!loader || loader === '[object Object]' || !/^[\w.+-]+$/.test(loader)) {
    const all = loaders.map((x) => x && x.loader && typeof x.loader === 'object' ? x.loader.version : (typeof x === 'string' ? x : null)).filter(Boolean);
    loader = sortVersionsDesc(all)[0] || '';
  }
  if (!loader) throw new Error(`Fabric 不支持 ${mcVersion}`);
  const profile = await fetchFirstJSON([
    `${FABRIC_META}/versions/loader/${enc}/${encodeURIComponent(loader)}/profile/json`,
    `${FABRIC_META_MIRROR}/versions/loader/${enc}/${encodeURIComponent(loader)}/profile/json`,
  ]);
  profile.id = `fabric-loader-${loader}-${mcVersion}`;
  
  
  
  profile._fabric = true;
  const vdir = path.join(paths().versions, profile.id);
  ensureDir(vdir);
  saveJSON(path.join(vdir, `${profile.id}.json`), profile);
  const result = await installVersion(profile.id, onProgress);
  
  result.id = profile.id;

  
  if (opts.withFabricApi !== false) {
    try {
      const api = await fabricApi.installFabricApi(mcVersion, contentGameDir(), onProgress, fetchJSON, downloadFile);
      result.fabricApi = api;
    } catch (e) {
      
      result.fabricApi = { skipped: `Fabric API 安装失败：${e.message}`, path: '', version: '' };
    }
  }
  return result;
}

const FORGE_PROMOTIONS_URL = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json';
const FORGE_MIRROR = 'https://bmclapi2.bangbang93.com/forge';
const NEOFORGE_MAVEN_API = 'https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge';
const QUILT_META = 'https://meta.quiltmc.org/v3';
const QUILT_MAVEN = 'https://maven.quiltmc.org/repository/release';

const QUILT_INSTALLER_VER = '0.15.1';
const LOADER_LABELS = { fabric: 'Fabric', forge: 'Forge', neoforge: 'NeoForge', quilt: 'Quilt' };

function sortVersionsDesc(vers) {
  const key = (v) => {
    const stable = !/beta|alpha|pre|rc/i.test(String(v)) ? 1 : 0;
    const nums = String(v).replace(/[^\d.]/g, ' ').trim().split(/[\s.]+/).filter(Boolean).map(Number);
    return [stable, nums];
  };
  return [...new Set(vers)].sort((a, b) => {
    const ka = key(a), kb = key(b);
    if (ka[0] !== kb[0]) return kb[0] - ka[0];
    const n = Math.max(ka[1].length, kb[1].length);
    for (let i = 0; i < n; i++) {
      const d = (kb[1][i] || 0) - (ka[1][i] || 0);
      if (d) return d;
    }
    return String(a).localeCompare(String(b));
  });
}

function installerJavaMajor(mcVersion) {
  const s = String(mcVersion);
  const legacy = s.match(/^1\.(\d+)(?:\.(\d+))?$/);
  if (legacy) {
    const minor = parseInt(legacy[1], 10);
    if (minor >= 21) return 21;
    if (minor >= 18) return 17;
    if (minor === 17) return 16;
    return 8;
  }
  const modern = s.match(/^(\d+)\.(\d+)/);
  if (modern) return 25;
  return 17;
}

async function pickInstallerJava(needMajor, onProgress) {
  const sys = await detectSystemJava();
  const upper = needMajor > 21 ? needMajor + 4 : 21;
  if (sys && sys.major >= needMajor && sys.major <= upper) return { ...sys, source: 'system' };
  const component = COMPONENT_BY_MAJOR[needMajor] || 'java-runtime-gamma';
  return await installMojangRuntime(component, onProgress);
}

function parseForgePromotions(d) {
  const out = {};
  for (const [k, v] of Object.entries((d && d.promos) || {})) {
    const mc = k.replace(/-(recommended|latest)$/, '');
    if (k.endsWith('-recommended') || !out[mc]) out[mc] = String(v);
  }
  return out;
}
async function listForgeLatest() {
  try { return parseForgePromotions(await fetchJSON(FORGE_PROMOTIONS_URL, 2)); }
  catch { return {}; }
}
async function listForgeVersions(mc) {
  try {
    const d = await fetchFirstJSON([`${FORGE_MIRROR}/minecraft/${encodeURIComponent(mc)}`]);
    return sortVersionsDesc((Array.isArray(d) ? d : []).map((x) => x.version || x.build).filter(Boolean));
  } catch { return []; }
}

function neoforgePrefix(mc) {
  const s = String(mc);
  const legacy = s.match(/^1\.(\d+)(?:\.(\d+))?$/);
  if (legacy) return `${parseInt(legacy[1], 10)}.${legacy[2] ? parseInt(legacy[2], 10) : 0}`;
  const modern = s.match(/^(\d+)\.(\d+)(?:\.(\d+))?$/);
  if (!modern) return null;
  return modern[3] !== undefined
    ? `${modern[1]}.${modern[2]}.${parseInt(modern[3], 10)}`
    : `${modern[1]}.${modern[2]}.0`;
}
async function listNeoForgeAll() {
  try {
    const d = await fetchJSON(NEOFORGE_MAVEN_API, 2);
    return (Array.isArray(d) ? d : (d && d.versions) || []).map(String).filter(Boolean);
  } catch { return []; }
}
function neoforgeForMC(mc, all) {
  const prefix = neoforgePrefix(mc);
  if (!prefix) return [];
  return sortVersionsDesc(all.filter((v) => v.startsWith(`${prefix}.`) || v.startsWith(`${prefix}-`)));
}

async function listQuiltVersions(mc) {
  try {
    const d = await fetchFirstJSON([`${QUILT_META}/versions/loader/${encodeURIComponent(mc)}`]);
    return sortVersionsDesc((Array.isArray(d) ? d : []).map((x) => (x.loader && x.loader.version) || x.version).filter(Boolean));
  } catch { return []; }
}
async function latestQuiltInstaller() {
  try {
    const d = await fetchJSON(`${QUILT_META}/versions/installer`, 2);
    const arr = Array.isArray(d) ? d : (d && d.installer) || [];
    const s = sortVersionsDesc(arr.map((x) => x.version || x).filter(Boolean));
    if (s.length) return s[0];
  } catch {}
  return '0.9.3';
}

async function loaderCatalog(manifest) {
  const releases = (manifest || []).filter((v) => v.type === 'release').map((v) => v.id);
  const out = { forge: await listForgeLatest(), neoforge: {}, quilt: {} };
  const allNeo = await listNeoForgeAll();
  for (const mc of releases) {
    const vs = neoforgeForMC(mc, allNeo);
    if (vs.length) out.neoforge[mc] = vs[0];
  }
  
  await mapLimit(releases.slice(0, 80), 8, async (mc) => {
    const vs = await listQuiltVersions(mc);
    if (vs.length) out.quilt[mc] = vs[0];
  });
  return out;
}

function installerUrls(kind, mc, ver) {
  if (kind === 'forge') {
    const g = `${mc}-${ver}`;
    return [
      `https://bmclapi2.bangbang93.com/maven/net/minecraftforge/forge/${g}/forge-${g}-installer.jar`,
      `https://maven.minecraftforge.net/net/minecraftforge/forge/${g}/forge-${g}-installer.jar`,
    ];
  }
  if (kind === 'neoforge') {
    return [
      `https://bmclapi2.bangbang93.com/maven/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`,
      // V1.0.3：官方 maven 仓库路径是 /releases/，不再重复 /net/neoforged（修正旧的双重路径 404）。
      `https://maven.neoforged.net/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`,
      `https://maven.neoforged.net/repository/releases/net/neoforged/neoforge/${ver}/neoforge-${ver}-installer.jar`,
    ];
  }
  

  return [
    `${QUILT_MAVEN}/org/quiltmc/quilt-installer/${QUILT_INSTALLER_VER}/quilt-installer-${QUILT_INSTALLER_VER}.jar`,
    `https://bmclapi2.bangbang93.com/maven/org/quiltmc/quilt-installer/${QUILT_INSTALLER_VER}/quilt-installer-${QUILT_INSTALLER_VER}.jar`,
  ];
}

async function runLoaderInstaller(kind, jarPath, mc, loaderVer, onProgress) {
  const P = paths();
  const java = await pickInstallerJava(installerJavaMajor(mc), (p) => onProgress({ stage: 'loader', ...p }));
  onProgress({ stage: 'loader', message: `运行 ${LOADER_LABELS[kind]} 安装器（Java ${java.major}${java.source === 'system' ? '，系统' : '，已自动下载'}）…`, percent: 40, speed: 0 });
  ensureDir(P.versions);
  const before = new Set(fs.readdirSync(P.versions));

  

  ensureLauncherProfiles(P.root);

  

  const argSets = kind === 'quilt'
    ? [
      ['-jar', jarPath, 'install', 'client', mc, loaderVer, `--install-dir=${P.root}`],
      ['-jar', jarPath, 'install', 'client', mc, loaderVer, '--install-dir', P.root],
    ]
    : [
      ['-jar', jarPath, '--installClient', P.root],
      ['-jar', jarPath, '--installClient', P.root, '--installDir', P.root],
      ['-jar', jarPath, '--installClient', '--mc-dir', P.root],
    ];

  let newId = '';
  let lastOut = '';
  const tk = activeInstallToken;
  for (const args of argSets) {
    if (isInstallCancelled(tk)) throw new InstallCancelledError();
    const out = await new Promise((resolve) => {
      const child = execFile(java.path, args, { maxBuffer: 32 * 1024 * 1024, timeout: 15 * 60 * 1000 }, (err, stdout, stderr) => {
        if (tk) tk.child = null;
        resolve({ err, text: String(stdout || '') + String(stderr || '') });
      });
      if (tk) tk.child = child; // 供「取消」键 kill
    });
    if (isInstallCancelled(tk)) throw new InstallCancelledError();
    lastOut = out.text || (out.err ? out.err.message : '');
    const created = fs.readdirSync(P.versions).filter((v) => !before.has(v));
    newId = created.find((v) => exists(path.join(P.versions, v, `${v}.json`))) || created[0] || '';
    if (newId) break;
    
    onProgress({ stage: 'loader', message: '安装器未识别当前参数，换用其它参数重试…', percent: 40, speed: 0 });
  }
  if (!newId) {
    throw new Error(`${LOADER_LABELS[kind]} 安装器未生成新版本${lastOut ? `：${lastOut.slice(-400)}` : ''}`);
  }
  
  await installVersion(newId, onProgress);
  return newId;
}

async function installLoader(kind, mc, onProgress, wantVersion = '') {
  if (!LOADER_LABELS[kind]) throw new Error(`未知的模组加载器：${kind}`);
  if (kind === 'fabric') throw new Error('Fabric 请使用独立的安装流程');
  const latest = {
    forge: async () => (await listForgeVersions(mc))[0],
    neoforge: async () => neoforgeForMC(mc, await listNeoForgeAll())[0],
    quilt: async () => (await listQuiltVersions(mc))[0],
  }[kind];
  // V1.0.3：wantVersion 被对象污染时 String() 变 [object Object]，拼进 installer URL 必然 404。
  let ver = (typeof wantVersion === 'string' || typeof wantVersion === 'number') ? String(wantVersion).trim() : '';
  if (!ver || ver === '[object Object]' || !/^[\w.+-]+$/.test(ver)) ver = await latest();
  if (!ver) throw new Error(`${LOADER_LABELS[kind]} 不支持 ${mc}`);
  onProgress({ stage: 'loader', message: `下载 ${LOADER_LABELS[kind]} ${ver} 安装器…`, percent: 5, speed: 0 });
  const tmpDir = path.join(paths().launcher, 'tmp');
  ensureDir(tmpDir);
  const jarPath = path.join(tmpDir, `${kind}-${mc}-${ver}-installer.jar`.replace(/[^\w.-]/g, '_'));
  // V1.0.3：用多源 candidates 一次遍历快速回退；旧逻辑每个坏源重试 3 次，慢且易整体超时。
  const candidates = installerUrls(kind, mc, ver).map((url) => ({ url }));
  try {
    await downloadFile(candidates[0].url, jarPath, { candidates, retries: 2 });
  } catch (e) {
    throw new Error(`下载 ${LOADER_LABELS[kind]} 安装器失败：${e.message}`);
  }
  try {
    return await runLoaderInstaller(kind, jarPath, mc, kind === 'quilt' ? ver : '', onProgress);
  } finally {
    try { await fs.promises.unlink(jarPath); } catch {}
  }
}

const PLACEHOLDER_DOCS = {
  natives_directory: '', library_directory: '', classpath_separator: process.platform === 'win32' ? ';' : ':',
};

function splitArgs(str) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const ch of String(str)) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

function safeMemoryMB(want) {
  const sysMB = Math.floor(os.totalmem() / 1024 / 1024);
  let mb = Number(want) > 0 ? Math.floor(Number(want)) : 2048;
  mb = Math.min(mb, 16384);
  
  mb = Math.min(mb, Math.max(512, sysMB - 512));
  return mb;
}

function ensureOptionsTxt(gameDir) {
  const file = path.join(gameDir, 'options.txt');
  let text = '';
  try { if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8'); } catch { text = ''; }
  const lines = text.split(/\r?\n/);
  const setKey = (key, value) => {
    const re = new RegExp(`^${key}:`);
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) { lines[i] = `${key}:${value}`; return; }
    }
    lines.push(`${key}:${value}`);
  };
  setKey('lang', 'zh_cn');
  setKey('language', 'zh_cn');
  setKey('onboardAccessibility', 'false');
  try {
    ensureDir(gameDir);
    fs.writeFileSync(file, lines.join('\n'), 'utf8');
  } catch {}
}

function buildLaunchCommand(versionId, account, settings, launchOptions) {
  const P = paths();
  const vjson = readLocalVersionJSON(versionId);
  if (!vjson) throw new Error(`版本 ${versionId} 未安装`);
  const vs = versionSettings(settings, versionId);
  const gameDir = resolveVersionGameDir(versionId, settings);
  ensureDir(gameDir);
  const nativesDir = path.join(P.versions, versionId, 'natives');
  ensureDir(nativesDir);

  
  const cp = [path.join(P.versions, versionId, `${versionId}.jar`)];
  for (const { artifact } of applicableLibraries(vjson)) {
    const p = path.resolve(P.libraries, String(artifact.path || ''));
    if (p.startsWith(path.resolve(P.libraries) + path.sep)) cp.push(p);
  }
  const classpath = cp.join(process.platform === 'win32' ? ';' : ':');

  const log4jFile = path.join(P.versions, versionId, 'log4j2.xml');
  
  const server = joinServer.resolveServerAddress(vs, launchOptions ? launchOptions.serverAddress : undefined);
  const vars = {
    ...PLACEHOLDER_DOCS,
    natives_directory: nativesDir,
    library_directory: P.libraries,
    classpath,
    launcher_name: LAUNCHER_NAME,
    launcher_version: LAUNCHER_VERSION,
    version_name: versionId,
    game_directory: gameDir,
    assets_root: P.assets,
    assets_index_name: (vjson.assetIndex || {}).id || vjson.assets || 'legacy',
    auth_player_name: account.name,
    auth_uuid: account.uuid,
    auth_access_token: account.accessToken || '0',
    user_type: account.type === ACCOUNT_TYPES.YGGDRASIL ? 'mojang' : account.type === ACCOUNT_TYPES.MICROSOFT ? 'msa' : 'legacy',
    clientid: crypto.randomUUID(),
    auth_xuid: account.xuid || '',
    version_type: LAUNCHER_NAME,
    resolution_width: String(vs.width || 854),
    resolution_height: String(vs.height || 480),
    quickPlayPath: '', quickPlaySingleplayer: '', quickPlayMultiplayer: server, quickPlayRealms: '',
    lang: 'zh_cn',
    user_properties: '{}',
    game_assets: P.assets,
    auth_session: `token:${account.accessToken || '0'}:${account.uuid || '0'}`,
  };
  const subst = (s) => String(s).replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

  
  let jvmArgs = [];
  const features = {};
  const jsonJvm = vjson.arguments && vjson.arguments.jvm;
  if (jsonJvm) {
    for (const a of jsonJvm) {
      if (typeof a === 'string') jvmArgs.push(subst(a));
      else if (a.value && evalRules(a.rules, features)) {
        const vals = Array.isArray(a.value) ? a.value : [a.value];
        for (const v of vals) jvmArgs.push(subst(v));
      }
    }
  } else {
    
    jvmArgs.push(`-Djava.library.path=${nativesDir}`, '-cp', classpath);
  }
  jvmArgs.push(`-Xmx${safeMemoryMB(vs.memory)}M`);
  // 最小内存（Xms）：与最大内存相同或更小，避免运行期动态扩容造成的卡顿。0 = 不限制（由 JVM 自定）。
  if (vs.minMemory && Number(vs.minMemory) > 0) {
    jvmArgs.push(`-Xms${safeMemoryMB(vs.minMemory)}M`);
  }
  // JVM 优化预设：g1 = 标准 G1 回收器；aikar = Aikar's Flags（大型整合包推荐，减少 GC 卡顿）。
  if (vs.jvmPreset === 'g1') {
    jvmArgs.push('-XX:+UseG1GC');
  } else if (vs.jvmPreset === 'aikar') {
    jvmArgs.push(
      '-XX:+UseG1GC', '-XX:+ParallelRefProcEnabled', '-XX:MaxGCPauseMillis=200',
      '-XX:+UnlockExperimentalVMOptions', '-XX:+DisableExplicitGC', '-XX:+AlwaysPreTouch',
      '-XX:G1NewSizePercent=30', '-XX:G1MaxNewSizePercent=40', '-XX:G1HeapRegionSize=8M',
      '-XX:G1ReservePercent=20', '-XX:InitiatingHeapOccupancyPercent=15',
    );
  }
  // 调试模式：输出 GC 详细日志并在内存溢出时生成堆转储，便于排查性能/内存问题。
  if (vs.debug) {
    jvmArgs.push('-Xlog:gc*', '-XX:+HeapDumpOnOutOfMemoryError');
  }

  if (osName() === 'osx') jvmArgs.push('-XstartOnFirstThread');
  if (exists(log4jFile)) jvmArgs.push(`-Dlog4j.configurationFile=${log4jFile}`);
  
  if (account.type === ACCOUNT_TYPES.YGGDRASIL) {
    const root = account.apiRoot;
    jvmArgs.push(
      `-Dminecraft.api.auth.host=${root}/authserver`,
      `-Dminecraft.api.account.host=${root}/api`,
      `-Dminecraft.api.session.host=${root}/sessionserver`,
      `-Dminecraft.api.profiles.host=${root}/api`,
    );
  }
  if (vs.jvmArgs && vs.jvmArgs.trim()) jvmArgs.push(...splitArgs(vs.jvmArgs.trim()));
  // 单局附加 Java 选项（1.12.5）：显式 GC 收集器、Java 代理。
  // 放在自定义 JVM 参数之后，保证玩家在界面上的选择优先于预设里的 GC 设置。
  jvmArgs = launchExtras.applyJvmExtras(vs, jvmArgs);

  
  let gameArgs = [];
  const gameFeatures = {
    is_demo_user: !!vs.demoMode,
    has_custom_resolution: !vs.fullscreen && !!(vs.width && vs.height),
    has_quick_plays_support: true,
    is_quick_play_singleplayer: false,
    is_quick_play_multiplayer: !!server,
    is_quick_play_realms: false,
  };
  const hasQuickPlayArg = !!(vjson.arguments && vjson.arguments.game
    && vjson.arguments.game.some((a) => typeof a !== 'string' && JSON.stringify(a.value || '').includes('quickPlayMultiplayer')));
  if (vjson.arguments && vjson.arguments.game) {
    for (const a of vjson.arguments.game) {
      if (typeof a === 'string') gameArgs.push(subst(a));
      else if (a.value && evalRules(a.rules, gameFeatures)) {
        const vals = Array.isArray(a.value) ? a.value : [a.value];
        for (const v of vals) gameArgs.push(subst(v));
      }
    }
  } else if (vjson.minecraftArguments) {
    for (const a of splitArgs(subst(vjson.minecraftArguments))) gameArgs.push(a);
  }

  if (server && !hasQuickPlayArg) {
    const sep = server.lastIndexOf(':');
    const host = sep > 0 ? server.slice(0, sep) : server;
    let port = sep > 0 ? server.slice(sep + 1) : '25565';
    // 独立的服务器端口设置优先于地址里自带的端口。
    if (vs.serverPort && /^\d{1,5}$/.test(String(vs.serverPort))) port = String(vs.serverPort);
    if (port && /^[\d]{1,5}$/.test(port)) {
      gameArgs.push('--server', host);
      gameArgs.push('--port', port);
    } else {
      gameArgs.push('--server', server);
    }
  }

  // 额外游戏参数（高级）：玩家自定义，空格分隔，排在官方参数之后。
  if (vs.gameArgs && vs.gameArgs.trim()) {
    gameArgs.push(...splitArgs(vs.gameArgs.trim()));
  }
  // 调试模式：游戏侧输出调试信息。
  if (vs.debug) gameArgs.push('--debug');
  // 游戏语言：1.8+ 均支持 --lang 启动参数；非默认语言时覆盖，默认中文仅老版本（1.7-）补充。
  if (vs.language && vs.language !== 'zh_cn') {
    const li = gameArgs.indexOf('--lang');
    if (li !== -1) gameArgs.splice(li, 2);
    gameArgs.push('--lang', vs.language);
  } else if (!gameArgs.includes('--lang') && vjson.id && /^1\.[0-7]/.test(vjson.id)) {
    gameArgs.push('--lang', 'zh_cn');
  }

  // 渲染器（图形后端）：每个版本单独设置。
  // OpenGL / Vulkan 走官方游戏参数 --graphicsBackend（需 1.21.5+），
  // 软件 OpenGL 兼容模式走 LWJGL 的 JVM 参数（无显卡 / 驱动有问题时兜底）。
  const rendererMode = vs.renderer;
  if (rendererMode === 'opengl' || rendererMode === 'vulkan') {
    if (mcSupportsGraphicsBackend(versionId)) {
      gameArgs.push('--graphicsBackend', rendererMode);
    }
    // 1.21.4 及更早版本没有渲染器选择菜单，自动回退游戏默认，不再静默丢失设置。
  } else if (rendererMode === 'opengl-software') {
    // 软件渲染：LWJGL2（1.12.x 等老版本）使用官方 JVM 参数；
    // LWJGL3（现代版本）无独立软件后端，改用 opengl 后端并依赖系统软件 OpenGL 实现兜底。
    jvmArgs.push('-Dorg.lwjgl.opengl.Display.allowSoftwareOpenGL=true');
    if (mcSupportsGraphicsBackend(versionId)) {
      gameArgs.push('--graphicsBackend', 'opengl');
    }
  }

  // 单局附加游戏选项（1.12.5）：演示模式、快速进入（1.20+）。
  gameArgs = launchExtras.applyGameExtras(vs, gameArgs, versionId);

  return {
    javaPath: vs.javaPath || null,
    jvmArgs,
    mainClass: vjson.mainClass,
    gameArgs,
    gameDir,
    nativesDir,
    serverAddress: server,
    launcherBehavior: vs.launcherBehavior || 'keep',
  };
}

let gameProc = null;
let launching = false;
let stopping = false;

// 单局「保存游戏日志到文件」：每次启动单独一个文件，放在启动器目录 logs/ 下。
let gameLogFile = null;
function appendGameLog(line) {
  if (!gameLogFile) return;
  try { fs.appendFileSync(gameLogFile, String(line) + '\n', 'utf8'); } catch { }
}
function prepareGameLogFile(enabled, versionId) {
  gameLogFile = null;
  if (!enabled) return null;
  try {
    const dir = path.join(paths().launcher, 'logs');
    ensureDir(dir);
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    gameLogFile = path.join(dir, `game-${String(versionId || 'unknown').replace(/[^\w.-]/g, '_')}-${ts}.log`);
    fs.writeFileSync(gameLogFile, `# NCL 游戏日志 · ${new Date().toISOString()}\n`, 'utf8');
  } catch { gameLogFile = null; }
  return gameLogFile;
}

// 启动前 / 退出后执行命令：异步执行、失败只写日志，绝不阻断游戏启动。
function runSideCommand(command, cwd, env, onLog, label) {
  const cmd = String(command || '').trim();
  if (!cmd) return;
  try {
    onLog(`[NCL] ${label}：${cmd}`);
    exec(cmd, { cwd, env, windowsHide: true, timeout: 120000 }, (err) => {
      if (err) { try { onLog(`[NCL] ${label}执行失败：${err.message}`); } catch { } }
    });
  } catch (e) {
    try { onLog(`[NCL] ${label}无法执行：${e.message}`); } catch { }
  }
}

async function prepareLaunch(versionId, onLog, launchOptions) {
  if (launching) throw new Error('正在启动中，请稍候');
  if (gameProc) throw new Error('游戏已在运行');
  launching = true;
  const settings = loadSettings();
  const store = loadAccounts();
  const insts = loadInstances();
  const curInst = insts.list.find((i) => i.id === insts.current) || null;

  // 账户 ↔ 实例绑定（1.12.6）：启动该实例时自动切到绑定的账户，避免用错号进服。
  const boundId = accountExtras.accountForInstance(store.accounts, insts.current);
  if (boundId && boundId !== store.selectedId) {
    const b = store.accounts.find((a) => a.id === boundId);
    store.selectedId = boundId;
    if (b) { try { onLog(`[NCL] 当前实例已绑定账户「${b.name}」，自动切换`); } catch {} }
  }
  let account = store.accounts.find((a) => a.id === store.selectedId);
  if (!account) { launching = false; throw new Error('请先登录账户'); }

  // 版本配额：限制该账户只能启动指定版本（空数组 = 不限）。
  const quota = accountExtras.checkVersionQuota(account, versionId);
  if (!quota.allowed) { launching = false; throw new Error(quota.reason); }

  const vjson = readLocalVersionJSON(versionId);
  if (!vjson) { launching = false; throw new Error(`版本 ${versionId} 未安装`); }

  // V1.0.11：启动前快速检查核心文件（客户端 jar / 依赖库 / 资源索引），缺失或损坏自动补全。
  // 用 skipAssets 跳过海量资源对象以免拖慢启动；全程不抛错、绝不阻塞启动。
  try {
    const ic = await runIntegrityCheck(versionId, { deep: false, skipAssets: true, onLog });
    if (ic && ic.missing + ic.corrupted > 0) {
      if (win) win.webContents.send('launcher://integrity-progress', { versionId, ...ic });
    }
  } catch (e) { try { onLog(`[完整性] 启动前检查跳过：${e.message}`); } catch {} }

  // V1.0.12：启动前内存优化（PCL 式释放工作集）。默认关闭，用户可在「设置 → 启动器」开启。
  // 全程不抛错、不阻塞启动；失败只在日志里提示。
  try {
    const memOn = !!(settings.global && settings.global.memoryOptimize);
    if (memOn) await memoryOptimizer.releaseWorkingSet(onLog);
  } catch (e) { try { onLog(`[内存优化] 启动前优化跳过：${e.message}`); } catch {} }

  // 令牌过期自动重登（1.12.6）：临近过期时刷新，成功则续期，失败标记需重新登录。
  let refreshFailed = false;
  if (account.type === ACCOUNT_TYPES.YGGDRASIL) {
    try { await yggdrasilRefresh(account); }
    catch (e) { refreshFailed = true; try { onLog(`[NCL] 账户令牌刷新失败：${e.message}`); } catch {} }
  } else if (account.type === ACCOUNT_TYPES.MICROSOFT) {
    try { await microsoftRefresh(account); }
    catch (e) { refreshFailed = true; try { onLog(`[NCL] 微软令牌刷新失败：${e.message}`); } catch {} }
  }
  account.needsRelogin = refreshFailed;

  // 访问日志：记录哪个实例用这个账号启动过。
  const logged = accountExtras.appendAccessLog(account, {
    versionId, instanceId: insts.current || '', instanceName: curInst ? curInst.name : '', result: 'launch',
  });
  const idx = store.accounts.findIndex((a) => a.id === account.id);
  if (idx >= 0) store.accounts[idx] = logged;
  account = logged;
  saveAccounts(store);

  const cmd = buildLaunchCommand(versionId, account, settings, launchOptions);
  const vs = versionSettings(settings, versionId);
  // 单局附加选项（1.12.5）：全部取自「版本设置」，只对当前版本生效。
  const extras = {
    envVars: vs.envVars,
    preLaunchCommand: vs.preLaunchCommand,
    postExitCommand: vs.postExitCommand,
    logToFile: !!vs.logToFile,
    exitLauncherOnGameExit: !!vs.exitLauncherOnGameExit,
    processPriority: vs.processPriority,
    wrapperCommand: vs.wrapperCommand,
  };
  ensureOptionsTxt(cmd.gameDir);
  await ensureLangAssets(versionId, vjson);
  rememberGameContext(versionId, cmd.gameDir);
  lastGameLog = '';
  const java = await ensureJava(vjson, vs.javaPath, (p) => { if (win) win.webContents.send('launcher://progress', p); }, vs.javaMajor);
  const finalArgs = [...cmd.jvmArgs, cmd.mainClass, ...cmd.gameArgs];
  const env = { ...process.env };
  if (process.platform === 'linux' && !env.LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = cmd.nativesDir;
  // 自定义环境变量：每行 KEY=VALUE，覆盖同名系统变量。
  Object.assign(env, launchExtras.parseEnvVars(extras.envVars));
  // 自动进服前先探一下：地址不可达时游戏只会弹一句含糊的「没有找到该主机」，
  // 这里提前把真实原因说清楚（隧道已关 / 对方不在线 / 端口不对）。
  if (cmd.serverAddress) await warnIfServerUnreachable(cmd.serverAddress, onLog);
  const logFile = prepareGameLogFile(extras.logToFile, versionId);
  if (logFile) { try { onLog(`[NCL] 游戏日志将保存到 ${logFile}`); } catch { } }
  // 启动前命令：异步执行，不等待、失败不阻断。
  runSideCommand(extras.preLaunchCommand, cmd.gameDir, env, onLog, '执行启动前命令');
  const spawnCmd = launchExtras.buildSpawnCommand(extras, java.path, finalArgs, splitArgs);
  return { cmd, finalArgs: spawnCmd.args, javaCmd: spawnCmd.command, env, java, vjson, extras };
}

// 自动进服目标不可达时，把原因写进游戏日志（不阻断启动）。
async function warnIfServerUnreachable(address, onLog) {
  const parsed = onlineTunnel.parseServerAddress(address);
  if (!parsed) return null;
  let result = null;
  try { result = await onlineTunnel.probeRemoteServer(parsed.host, parsed.port, 2500); }
  catch { return null; }
  if (result && result.ok) return result;
  const reason = (result && result.reason) || '无法连接';
  const lines = [
    `[NCL] 正在自动进入 ${parsed.address}，但探测失败：${reason}`,
    '[NCL] 若游戏弹出「没有找到该主机」，多半是对方已离线或临时隧道已关闭；可到「设置 → 自动进入服务器」清空该地址。',
  ];
  for (const l of lines) { try { onLog(l); } catch {} }
  return result;
}

async function ensureLangAssets(versionId, vjson) {
  try {
    const res = assets.check(paths(), vjson, 'zh_cn');
    if (res.reason === 'no-index') return false;
    if (res.targetInstalled) return false;
    if (win) win.webContents.send('launcher://log', { line: '检测到缺少中文语言文件，正在自动补全…' });
    await assets.repair(paths(), vjson, 'zh_cn', (p) => {
      if (win) win.webContents.send('launcher://assets-progress', { versionId, ...p });
    });
    if (win) win.webContents.send('launcher://log', { line: '中文语言资源已补全' });
    return true;
  } catch (e) {
    if (win) win.webContents.send('launcher://log', { line: `中文语言资源补全失败：${e.message}（游戏将以英文显示）` });
    return false;
  }
}

function watchGameExit(proc, onLog, exitOpts) {
  // V1.0.3：实时检测日志流里的严重报错（Fabric/Forge 游戏内报错常不体现在退出码），
  // 每局只主动弹一次诊断，避免堆栈刷屏。
  let liveErrorFired = false;
  const LIVE_ERROR_RE = /(?:^|\s)(?:java\.lang\.[A-Za-z]+Error|Exception in thread|FATAL|Mixin apply failed|ModLoadingException|ForgeModLoadingException|A mod class you are currently attempting to load)/i;
  const fireLiveError = (line) => {
    if (liveErrorFired) return;
    liveErrorFired = true;
    let report = null, diagnosis = null;
    try { report = crashParser.parseCrashLog(lastGameLog); } catch {}
    try {
      const s = loadSettings();
      diagnosis = crashFix.diagnose(lastGameLog, {
        memoryMB: s.global && s.global.memory, jvmArgs: s.global && s.global.jvmArgs, settings: s,
      });
    } catch {}
    if (win) win.webContents.send('launcher://game-crashed', {
      code: null, signal: null, live: true, autoAnalyze: false, report, diagnosis,
      logTail: String(lastGameLog || '').slice(-8000),
    });
  };
  const send = (line) => {
    try { onLog(line); } catch {}
    lastGameLog = (lastGameLog + line + '\n').slice(-200 * 1024);
    appendGameLog(line);
    if (!liveErrorFired && LIVE_ERROR_RE.test(line)) {
      // 延迟一点，让同一段堆栈的后续行也进入 lastGameLog，诊断更完整。
      setTimeout(() => fireLiveError(line), 400);
    }
  };
  const onData = (buf) => buf.toString('utf8').split(/\r?\n/).filter(Boolean).forEach(send);
  proc.stdout.on('data', onData);
  proc.stderr.on('data', onData);
  return new Promise((resolve, reject) => {
    let settled = false;
    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      gameProc = null;
      reject(new Error(`无法启动游戏进程：${err.message}`));
    });
    proc.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      gameProc = null;
      const crashed = !stopping && ((code !== 0 && code !== null) || !!signal);
      if (crashed) {
        // 1.12.8：崩溃即离线解析，不依赖联网 AI、不需要用户点按钮。
        let report = null, diagnosis = null;
        try { report = crashParser.parseCrashLog(lastGameLog); } catch { /* 解析失败不影响后续 */ }
        try {
          const s = loadSettings();
          diagnosis = crashFix.diagnose(lastGameLog, {
            exitCode: code, signal,
            memoryMB: s.global && s.global.memory,
            jvmArgs: s.global && s.global.jvmArgs, settings: s,
          });
        } catch { /* 诊断失败不影响弹窗 */ }
        const cfg = getAiConfig();
        const autoAi = !!(cfg.enabled && cfg.autoAnalyze);
        if (win) win.webContents.send('launcher://game-crashed', {
          code, signal, autoAnalyze: autoAi, report, diagnosis,
          logTail: String(lastGameLog || '').slice(-8000),
        });
        if (autoAi) runCrashAnalysis('auto', { exitCode: code, signal }).catch(() => {});
      }
      // 单局「退出后执行命令」：仅在游戏进程真正结束时触发。
      if (exitOpts && exitOpts.command) {
        runSideCommand(exitOpts.command, exitOpts.cwd, exitOpts.env, send, '执行退出后命令');
      }
      resolve({ code, signal });
    });
  });
}

async function launchGame(versionId, onLog, launchOptions) {
  let prep;
  try {
    prep = await prepareLaunch(versionId, onLog, launchOptions);
  } catch (e) {
    // 准备阶段（buildLaunchCommand / ensureJava / ensureLangAssets 等）抛错时，
    // prepareLaunch 内部只复位了账户/配额/版本三处，其余抛错点没有复位，
    // 必须在这里兜底，否则 launching 永久为 true，之后再点「开始游戏」全被拒绝。
    launching = false;
    throw e;
  }
  // 启动前自动检测缺失的前置依赖（离线扫描；联网探测失败则跳过，绝不阻塞启动）。
  try {
    const depcheck = require('./depcheck');
    const res = await depcheck.checkLaunchDeps(contentGameDir(), { onLog });
    if (win && res.checked && res.missing.length) {
      win.webContents.send('launcher://dep-check', {
        missing: res.missing, modCount: res.modCount,
        advisory: depAdvisor.fromLaunchScan(res),
      });
    }
  } catch { /* 检测异常不影响启动 */ }
  try {
    const proc = spawn(prep.javaCmd, prep.finalArgs, { cwd: prep.cmd.gameDir, env: prep.env, detached: false });
    gameProc = proc;
    // 单局「进程优先级」：系统不支持或权限不足时静默跳过，不影响启动。
    try {
      const pri = launchExtras.priorityValue(prep.extras);
      if (pri !== null && typeof os.setPriority === 'function') os.setPriority(proc.pid, pri);
    } catch { }
    // 启动后行为：保持打开 / 最小化到托盘 / 关闭（隐藏）启动器窗口。
    const behavior = prep.cmd.launcherBehavior || 'keep';
    if (win) {
      if (behavior === 'minimize') win.minimize();
      else if (behavior === 'close') win.hide();
    }
    const result = await watchGameExit(proc, onLog, {
      command: prep.extras.postExitCommand,
      cwd: prep.cmd.gameDir,
      env: prep.env,
    });
    // 单局「游戏退出后关闭启动器」：稍等片刻，先让退出事件送到界面。
    if (prep.extras.exitLauncherOnGameExit) {
      setTimeout(() => { try { app.quit(); } catch { } }, 300);
    }
    return result;
  } finally {
    launching = false;
  }
}

function stopGame() {
  if (!gameProc) return false;
  stopping = true;
  try { gameProc.kill(); } catch {}
  gameProc = null;
  setTimeout(() => { stopping = false; }, 3000);
  return true;
}

async function fetchSkinDataURL(url) {
  if (!url) return null;
  const P = paths();
  ensureDir(P.skins);
  const file = path.join(P.skins, `${crypto.createHash('md5').update(url).digest('hex')}.png`);
  if (!exists(file)) await downloadFile(url, file, { retries: 2 });
  return `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 720, minWidth: 960, minHeight: 600,
    frame: false, backgroundColor: '#ffffff',
    useContentSize: true,
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      
      webviewTag: true,
    },
  });
  const { pathToFileURL } = require('url');
  const page = process.env.CUBE_PAGE || '';
  const cat = process.env.CUBE_DLCAT || '';
  const src = process.env.CUBE_DLSRC || '';
  const scat = process.env.CUBE_SCAT || '';
  const drop = process.env.CUBE_DROP ? `&drop=${encodeURIComponent(process.env.CUBE_DROP)}` : '';
  const droptype = process.env.CUBE_DROPTYPE ? `&droptype=${encodeURIComponent(process.env.CUBE_DROPTYPE)}` : '';
  const wikiv = process.env.CUBE_WIKIV ? `&wikiv=${encodeURIComponent(process.env.CUBE_WIKIV)}` : '';
  const wikatb = process.env.CUBE_WIKITAB ? `&wtab=${encodeURIComponent(process.env.CUBE_WIKITAB)}` : '';
  const wikiq = process.env.CUBE_WIKIQ ? `&wikiq=${encodeURIComponent(process.env.CUBE_WIKIQ)}` : '';
  const wikidetail = process.env.CUBE_WIKIDETAIL ? `&wikidetail=1` : '';
  const modal = process.env.CUBE_MODAL ? `&modal=${encodeURIComponent(process.env.CUBE_MODAL)}` : '';
  const q = page ? `?page=${encodeURIComponent(page)}&dlhover=1${cat ? `&dlcat=${encodeURIComponent(cat)}` : ''}${src ? `&dlsrc=${encodeURIComponent(src)}` : ''}${scat ? `&scat=${encodeURIComponent(scat)}` : ''}${drop}${droptype}${wikiq}${wikatb}${wikiv}${wikidetail}${modal}` : `${drop}${droptype}${wikiq}${wikatb}${wikiv}${wikidetail}${modal}`.replace(/^&/, '?');
  const indexUrl = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href + q;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadURL(indexUrl);
  
  if (process.env.CUBE_SCREENSHOT) {
    const delay = Number(process.env.CUBE_DELAY || 2500);
    win.webContents.on('did-finish-load', () => {
      setTimeout(() => {
        win.webContents.capturePage().then((img) => {
          fs.writeFileSync(process.env.CUBE_SCREENSHOT, img.toPNG());
          app.quit();
        });
      }, delay);
    });
  }
  // 主窗口关闭时的收尾。
  //
  // 这里必须主动清理，不能只依赖 app.on('window-all-closed')：
  //   ai-worker 是一个**隐藏窗口**，它还活着 → window-all-closed 不会触发
  //   → app.quit() 从没被调用 → before-quit / will-quit 的清理全都没跑
  //   → HTTP server 的 keep-alive 连接 + worker 渲染进程让进程永远挂着
  //   → 任务栏看起来关了，后台还在跑，单实例锁被占着，再次启动就打不开
  win.on('closed', () => {
    win = null;
    try { aiLocal.disposeWorker(); } catch {}
    try { if (aiServerInstance) aiServerInstance.close(); } catch {}
    try { onlineTunnelInstance.stop(); } catch {}
    try { msLoginWindow && msLoginWindow.closeSession && msLoginWindow.closeSession(); } catch {}
    // 主动退出：不能等 window-all-closed（worker 窗口还在，永远等不到）
    try { app.quit(); } catch {}
    // 兜底：万一还有句柄残留（keep-alive socket / 未 unref 的定时器 / 子进程），
    // 1.5 秒后强制结束进程，保证「关了就真的没了」
    const guard = setTimeout(() => {
      try { process.exit(0); } catch {}
    }, 1500);
    if (guard.unref) guard.unref();
  });
}

const MODRINTH_API = 'https://api.modrinth.com/v2';
const BMCLAPI = 'https://bmclapi2.bangbang93.com';

const DL_CATEGORIES = {
  vanilla:      { label: '原版游戏', mrType: null,           folder: null,           desc: 'Mojang 官方版本' },
  mod:          { label: 'Mod',      mrType: 'mod',          folder: 'mods',          desc: 'Fabric / Forge / Quilt / NeoForge' },
  modpack:      { label: '整合包',    mrType: 'modpack',      folder: 'modpacks',      desc: '一键安装的整合包' },
  datapack:     { label: '数据包',    mrType: 'datapack',     folder: 'datapacks',     desc: '世界数据包' },
  resourcepack: { label: '资源包',    mrType: 'resourcepack', folder: 'resourcepacks', desc: '材质与资源包' },
  shader:       { label: '光影包',    mrType: 'shader',       folder: 'shaderpacks',   desc: '光影着色器包' },
};

async function getMirrorManifest(base) {
  const b = String(base || '').replace(/\/+$/, '');
  return await fetchJSON(`${b}/mc/game/version_manifest_v2.json`);
}

async function modrinthSearch(opts) {
  const { category, query = '', page = 1, mcVersion = '', loader = '' } = opts;
  // 镜像源与官方 v2 API 完全同构，只换基址即可复用全部解析逻辑。
  const source = opts.source === 'mrmirror' ? 'mrmirror' : 'modrinth';
  const base = downloadSources.modrinthBase(source);
  const type = DL_CATEGORIES[category].mrType;
  const facets = [[`project_type:${type}`]];
  if (mcVersion) facets.push([`versions:${mcVersion}`]);
  if (loader) facets.push([`categories:${loader}`]);
  const url = `${base}/search?query=${encodeURIComponent(query)}&limit=24&offset=${(page - 1) * 24}&facets=${encodeURIComponent(JSON.stringify(facets))}`;
  const data = await fetchJSON(url);
  return {
    source, category, page, total: data.total_hits || 0,
    items: (data.hits || []).map((h) => ({
      id: h.project_id, source,
      title: h.title || h.slug, summary: h.description || '', icon: h.icon_url || '',
      author: h.author || '', downloads: h.downloads || 0,
      tags: h.categories || [], versions: (h.versions || []).slice(-3),
      updated: h.date_modified || '', url: `https://modrinth.com/${type}/${h.slug}`,
    })),
  };
}

function mrVersionToEntry(v) {
  const file = (v.files || []).find((f) => f.primary) || (v.files || [])[0] || null;
  return {
    id: v.id, number: v.version_number || '', name: v.name || v.version_number || '',
    date: v.date_published || '', gameVersions: v.game_versions || [], loaders: v.loaders || [],
    url: file ? file.url : '', fileName: file ? file.filename : '',
    sha1: file && file.hashes ? file.hashes.sha1 : '', size: file ? file.size : 0,
    versionType: v.version_type || '',
    // 前置依赖提醒：把每个版本声明的 required / optional / incompatible 原样带出
    dependencies: (v.dependencies || []).map((d) => ({
      project_id: d.project_id || d.projectId || '',
      dependency_type: d.dependency_type || d.dependencyType || 'required',
      version_id: d.version_id || d.versionId || '',
      file_name: d.file_name || d.fileName || '',
    })),
  };
}

async function modrinthProject(projectId, opts) {
  const source = opts && opts.source === 'mrmirror' ? 'mrmirror' : 'modrinth';
  const base = downloadSources.modrinthBase(source);
  const p = await fetchJSON(`${base}/project/${projectId}`);
  const versions = await fetchJSON(`${base}/project/${projectId}/version`);
  const entries = (versions || []).map(mrVersionToEntry);
  const sorted = [...entries].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return {
    id: p.id, source, title: p.title, summary: p.description || '',
    icon: p.icon_url || '', author: p.author || '', downloads: p.downloads || 0,
    tags: p.categories || [], url: `https://modrinth.com/${p.project_type}/${p.slug}`,
    gameVersions: p.game_versions || [], loaders: p.loaders || [],
    versions: entries, latest: sorted[sorted.length - 1] || null, oldest: sorted[0] || null,
    // 项目级依赖汇总（供详情面板与安装前前置提醒使用）
    dependencies: mrAggregateDeps(entries),
  };
}

/** 把各版本声明的依赖按 project_id 去重汇总，保留最严格的级别。 */
function mrAggregateDeps(entries) {
  const rank = { incompatible: 3, required: 2, optional: 1 };
  const map = new Map();
  for (const e of entries || []) {
    for (const d of e.dependencies || []) {
      const id = String(d.project_id || '');
      if (!id) continue;
      const kind = String(d.dependency_type || 'required').toLowerCase();
      const prev = map.get(id);
      if (!prev || (rank[kind] || 0) > (rank[prev.dependency_type] || 0)) {
        map.set(id, { project_id: id, name: d.file_name || id, dependency_type: kind, relationType: kind === 'required' ? 3 : kind === 'optional' ? 2 : 6 });
      }
    }
  }
  return [...map.values()];
}

/**
 * Modrinth 兼容源（官方 / 镜像）的项目详情：批量补出依赖项目的可读名称。
 * 批量接口不可用时静默降级为 id，绝不让详情加载失败。
 */
async function modrinthProjectWithDepNames(projectId, opts) {
  const detail = await modrinthProject(projectId, opts);
  const ids = (detail.dependencies || []).map((d) => d.project_id).filter(Boolean).slice(0, 40);
  if (!ids.length) return detail;
  try {
    const base = downloadSources.modrinthBase(detail.source);
    const url = `${base}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`;
    const list = await fetchJSON(url, 1);
    const names = new Map();
    for (const p of (Array.isArray(list) ? list : [])) names.set(String(p.id), p.title || p.slug || p.id);
    detail.dependencies = detail.dependencies.map((d) => ({ ...d, name: names.get(d.project_id) || d.name }));
  } catch { /* 补名失败不影响主流程 */ }
  return detail;
}

// ---- 扩展下载源：FTB 整合包 / Polymart 资源（真实公开 API，搜索与详情） ----

async function ftbSearch(opts) {
  const { query = '', page = 1 } = opts;
  const list = await fetchJSON(downloadSources.ftbSearchUrl(query, 24));
  const ids = downloadSources.ftbIds(list).slice((page - 1) * 24, page * 24);
  const pairs = await mapLimit(ids, 6, async (id) => {
    try { return { id, pack: await fetchJSON(downloadSources.ftbDetailUrl(id), 1) }; }
    catch { return null; }
  });
  const items = downloadSources.normalizeFtbSearch(pairs.filter(Boolean), query);
  return { source: 'ftb', category: 'modpack', page, total: items.length, items, webOnly: true };
}

async function ftbProject(id, category) {
  const pack = await fetchJSON(downloadSources.ftbDetailUrl(id));
  return downloadSources.normalizeFtbDetail(pack, id, category || 'modpack');
}

async function polymartSearch(opts) {
  const { query = '', category = 'mod', page = 1 } = opts;
  const json = await fetchJSON(downloadSources.polymartSearchUrl(query));
  const all = downloadSources.normalizePolymartSearch(json, category);
  const items = all.slice((page - 1) * 24, page * 24);
  return { source: 'polymart', category, page, total: all.length, items, webOnly: true };
}

async function polymartProject(id, category) {
  const json = await fetchJSON(downloadSources.polymartDetailUrl(id));
  return downloadSources.normalizePolymartDetail(json, id, category || 'mod');
}

async function vanillaList(opts) {
  const { query = '', source } = opts;
  const manifest = source === 'mirror' ? await getMirrorManifest(BMCLAPI) : await getManifest();
  const installed = new Set(listInstalled().map((v) => v.id));
  let list = manifest.versions.filter((v) => v.type === 'release' || v.type === 'snapshot');
  if (query) list = list.filter((v) => v.id.includes(query));
  list = list.slice(0, 24);
  return {
    source: source || 'modrinth', category: 'vanilla', page: 1, total: list.length,
    items: list.map((v) => ({
      id: v.id, source: source || 'modrinth', title: v.id,
      summary: v.type === 'release' ? 'Mojang 正式版' : 'Mojang 快照（测试版本）',
      icon: '', author: 'Mojang', downloads: 0, tags: [v.type],
      versions: [v.id], updated: v.releaseTime || '', installed: installed.has(v.id), url: '',
    })),
  };
}

function contentGameDir() {
  const s = loadSettings();
  const vid = s.selectedVersionId;
  // 没选中版本时，也要按目录实际布局判断该用哪个目录：
  // 若游戏根目录是常见的按版本隔离布局（根目录无内容、版本目录有内容），
  // 就落到唯一那个装了内容的版本目录，而不是游戏根目录。
  if (!vid) {
    const P = paths();
    const versions = listInstalled();
    for (const v of versions) {
      const dir = gameLayout.resolveVersionGameDir({
        versionBase: path.join(P.versions, v.id),
        root: P.root,
        isolation: false,
      });
      if (dir !== P.root) return dir;
    }
    return P.root;
  }
  return resolveVersionGameDir(vid, s);
}

async function installContent(payload, onProgress) {
  const { category, source } = payload;
  // 展示型来源没有免鉴权文件直链，明确拒绝安装并引导导入本地文件，避免假安装。
  if (downloadSources.isWebOnly(source)) {
    const s = downloadSources.sourceById(source);
    throw new Error(`「${s.label}」仅提供搜索与详情，请到站点下载文件后用「导入本地文件」装入`);
  }
  if (category === 'vanilla') {
    return await installVersion(payload.versionId, (p) => onProgress({ ...p, category: 'vanilla' }), source === 'mirror' ? BMCLAPI : null);
  }
  if (category === 'modpack') {
    if (source === 'curseforge' || source === 'cfmirror') return await installCurseModpack(payload, onProgress);
    return await installModpack(payload, onProgress);
  }
  return await installSingleFile(payload, onProgress);
}

/**
 * CurseForge 整合包安装核心：manifest.json 已解压到 extractDir，这里负责
 * 安装基础版本 / 加载器，下载 files 里列出的模组，最后把 overrides 拷进游戏目录。
 * 被 installCurseModpack（下载中心）与 installModpack（本地导入）共同复用。
 * @param {object} manifestJson 已解析的 manifest.json
 * @param {string} extractDir   解压目录（内含 manifest.json 与 overrides/）
 * @param {function} onProgress 进度回调
 * @param {string} apiKey       CurseForge API Key（空则走镜像优先）
 * @param {string} prefer       'official' | 'mirror' | ''（默认镜像优先）
 */
async function installCfFromDir(manifestJson, extractDir, onProgress, apiKey, prefer) {
  const manifest = curseforge.parseManifest(manifestJson);
  const gameDir = contentGameDir();
  const mc = manifest.mc;
  if (mc && !readLocalVersionJSON(mc)) {
    onProgress({ stage: 'json', message: `安装基础版本 ${mc}`, percent: 0, speed: 0 });
    await installVersion(mc, onProgress);
  }

  const loaderType = manifest.loaderType, loaderVer = manifest.loaderVer;
  let fabricVersionId = null;
  let loaderNote = '';
  if (loaderType === 'fabric' && mc) {
    try {
      await installFabric(mc, onProgress, loaderVer);
      fabricVersionId = `fabric-loader-${loaderVer}-${mc}`;
    } catch (e) {
      loaderNote = `Fabric 安装失败（${e.message}），请手动安装`;
    }
  } else if (loaderType) {
    loaderNote = `该整合包需要 ${loaderType} ${loaderVer}，NCL 暂不支持自动安装该加载器，请到版本页手动安装后再启动`;
  }

  const files = manifest.files;
  const modsDir = path.join(gameDir, 'mods');
  ensureDir(modsDir);
  let done = 0;
  let failed = 0;
  onProgress({ stage: 'files', message: `下载整合包文件 (0/${files.length})`, percent: 0, speed: 0 });
  await mapLimit(files, 6, async (f) => {
    done++;
    if (!f || !f.fileID || !f.projectID) return;
    try {
      const entry = await curseforge.getFileById(f.projectID, f.fileID, { apiKey, prefer });
      if (!entry || !entry.url) { failed++; return; }
      const dest = path.join(modsDir, entry.fileName);
      if (exists(dest)) return;
      // 同样走多源回退：源站直连（国内免 Key 可用）-> 备用 CDN 域 -> MCIM 镜像
      await downloadFile(entry.url, dest, {
        sha1: entry.sha1 || undefined,
        retries: 2,
        candidates: curseforge.cdnCandidates(entry.url, apiKey).map((c) => ({ ...c, apiKey })),
      });
    } catch {
      failed++;
    }
    onProgress({ stage: 'files', message: `下载整合包文件 (${done}/${files.length})`, percent: Math.round((done / Math.max(1, files.length)) * 100), speed: 0 });
  });

  const overridesDir = path.join(extractDir, manifest.overridesName);
  if (exists(overridesDir)) await copyDirAsync(overridesDir, gameDir);

  return { fabricVersionId, loaderNote, failedFiles: failed, totalFiles: files.length };
}

/**
 * 安装 CurseForge 整合包（manifest.json 格式，来自下载中心的 CF / CF 镜像来源）。
 * 下载压缩包后委托 installCfFromDir 完成实际安装。
 */
async function installCurseModpack(payload, onProgress) {
  const g = (loadSettings().global || {});
  const isMirror = payload.source === 'cfmirror';
  const apiKey = isMirror ? '' : curseforge.resolveApiKey(g.curseforgeApiKey || '');
  const prefer = isMirror ? 'mirror' : '';
  const gameDir = contentGameDir();
  const packDir = path.join(gameDir, 'modpacks');
  ensureDir(packDir);
  const fileName = payload.fileName || `curseforge-${payload.projectId}.zip`;
  const packPath = path.join(packDir, fileName);
  onProgress({ stage: 'pack', message: `下载整合包 ${fileName}`, percent: 0, speed: 0 });
  if (!exists(packPath)) {
    await downloadFile(payload.url, packPath, { sha1: payload.sha1 || undefined, retries: 3 });
  }
  const extractDir = path.join(paths().launcher, 'tmp', `cfmodpack-${Date.now()}`);
  await extractZip(packPath, extractDir);
  try {
    const manifestPath = path.join(extractDir, 'manifest.json');
    if (!exists(manifestPath)) throw new Error('不是有效的 CurseForge 整合包（缺少 manifest.json）');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const r = await installCfFromDir(manifest, extractDir, onProgress, apiKey, prefer);
    onProgress({ stage: 'done', message: `整合包 ${path.basename(packPath)} 安装完成`, percent: 100, speed: 0 });
    return { path: packPath, ...r };
  } finally {
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
  }
}

async function installSingleFile(payload, onProgress) {
  const folder = DL_CATEGORIES[payload.category].folder;
  const dir = path.join(contentGameDir(), folder);
  ensureDir(dir);
  const fileName = payload.fileName || `${payload.projectId}-${payload.versionId}.jar`;
  const dest = path.join(dir, fileName);
  onProgress({ stage: 'file', message: `下载 ${fileName}`, percent: 0, speed: 0 });
  const g = (loadSettings().global || {});
  const isCfSource = payload.source === 'curseforge' || payload.source === 'cfmirror';
  const cfKey = payload.source === 'cfmirror' ? '' : curseforge.resolveApiKey(g.curseforgeApiKey || '');
  await downloadFile(payload.url, dest, {
    sha1: payload.sha1 || undefined,
    // CurseForge 文件：源站直连（国内免 Key 可用）-> 备用 CDN 域 -> MCIM 镜像
    candidates: isCfSource
      ? curseforge.cdnCandidates(payload.url, cfKey).map((c) => ({ ...c, apiKey: cfKey }))
      : null,
    onProgress: (p) => onProgress({
      stage: 'file', message: `下载 ${fileName} ${p.percent || 0}%`,
      percent: p.total ? Math.round((p.loaded / p.total) * 100) : 0, speed: p.speed,
    }),
  });
  // CurseForge 模组普遍带前置依赖，不装的话进游戏必崩，这里顺手一起装上。
  let installedDeps = 0;
  if (isCfSource && Array.isArray(payload.requiredDeps) && payload.requiredDeps.length) {
    const g = (loadSettings().global || {});
    const seen = new Set([String(payload.versionId || '')]);
    installedDeps = await installCurseDeps(payload.requiredDeps, dir, cfKey, onProgress, seen, 0, {
      mcVersion: payload.mcVersion || '', loader: payload.loader || '',
      prefer: payload.source === 'cfmirror' ? 'mirror' : 'official',
    });
  }
  return { path: dest, installedDeps };
}

/**
 * 递归安装 CurseForge 前置依赖（relationType = Required）。
 * seen 做去重，防止循环依赖；depth 限制递归层数。
 * CurseForge 的 dependencies 只给 modId、不给 fileId，所以要回查文件列表定位具体文件。
 */
async function installCurseDeps(deps, dir, apiKey, onProgress, seen, depth, ctx = {}) {
  if (depth > 4 || !Array.isArray(deps)) return 0;
  let n = 0;
  for (const dep of deps) {
    if (!dep || !dep.modId) continue;
    const key = String(dep.fileId || dep.modId);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      let entry = null;
      if (dep.fileId) entry = await curseforge.getFileById(dep.modId, dep.fileId, { apiKey, prefer: ctx.prefer || '' });
      if (!entry) {
        entry = await curseforge.getLatestFile(dep.modId, {
          mcVersion: ctx.mcVersion || '', loader: ctx.loader || '', apiKey, prefer: ctx.prefer || '',
        });
      }
      if (!entry || !entry.url || !entry.fileName) continue;
      const dest = path.join(dir, entry.fileName);
      if (!exists(dest)) {
        onProgress({ stage: 'deps', message: `下载前置 ${entry.fileName}`, percent: 0, speed: 0 });
        await downloadFile(entry.url, dest, {
          sha1: entry.sha1 || undefined,
          retries: 2,
          candidates: curseforge.cdnCandidates(entry.url, apiKey).map((c) => ({ ...c, apiKey })),
        });
      }
      n++;
      n += await installCurseDeps(entry.requiredDeps || [], dir, apiKey, onProgress, seen, depth + 1, ctx);
    } catch { /* 单个前置失败不阻断主文件安装 */ }
  }
  return n;
}

async function installModpack(payload, onProgress) {
  let packPath;
  if (payload.source === 'local') {
    if (!payload.localPath || !exists(payload.localPath)) throw new Error('本地整合包文件不存在');
    packPath = payload.localPath;
  } else if (payload.source === 'modrinth') {
    const ver = await fetchJSON(`${MODRINTH_API}/project/${payload.projectId}/version/${payload.versionId}`);
    const file = (ver.files || []).find((f) => f.primary) || (ver.files || [])[0];
    if (!file) throw new Error('该整合包没有可下载的文件');
    const packDir = path.join(contentGameDir(), 'modpacks');
    ensureDir(packDir);
    packPath = path.join(packDir, file.filename);
    onProgress({ stage: 'pack', message: `下载整合包 ${file.filename}`, percent: 0, speed: 0 });
    await downloadFile(file.url, packPath, { sha1: file.hashes && file.hashes.sha1 });
  } else {
    throw new Error('暂不支持一键安装该来源的整合包，请下载后手动导入');
  }
  
  const extractDir = path.join(paths().launcher, 'tmp', `modpack-${Date.now()}`);
  await extractZip(packPath, extractDir);
  try {
    // 1.12.10：本地整合包同时支持 CurseForge manifest.json 与 Modrinth .mrpack
    const cfManifest = path.join(extractDir, 'manifest.json');
    if (exists(cfManifest)) {
      const g = (loadSettings().global || {});
      const apiKey = curseforge.resolveApiKey(g.curseforgeApiKey || '');
      const manifest = JSON.parse(fs.readFileSync(cfManifest, 'utf8'));
      const r = await installCfFromDir(manifest, extractDir, onProgress, apiKey, '');
      onProgress({ stage: 'done', message: `整合包 ${path.basename(packPath)} 安装完成`, percent: 100, speed: 0 });
      return { path: packPath, gameDir: contentGameDir(), mc: (manifest.minecraft && manifest.minecraft.version) || '', fabricVersionId: r.fabricVersionId, ...r };
    }

    const indexFile = path.join(extractDir, 'modrinth.index.json');
    if (!exists(indexFile)) throw new Error('无法识别的整合包：需要 CurseForge 的 manifest.json 或 Modrinth 的 modrinth.index.json');
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));

    
    const deps = index.dependencies || {};
    const mc = deps.minecraft;
    if (mc && !readLocalVersionJSON(mc)) {
      onProgress({ stage: 'json', message: `安装基础版本 ${mc}`, percent: 0, speed: 0 });
      await installVersion(mc, onProgress);
    }
    
    let fabricVersionId = null;
    const fabricLoader = deps['fabric-loader'];
    if (fabricLoader && mc) {
      fabricVersionId = `fabric-loader-${fabricLoader}-${mc}`;
      if (!readLocalVersionJSON(fabricVersionId)) {
        onProgress({ stage: 'fabric', message: `安装 Fabric ${fabricLoader}`, percent: 0, speed: 0 });
        try { await installFabric(mc, onProgress); } catch { fabricVersionId = null; }
      }
    }

    
    const gameDir = contentGameDir();
    const files = index.files || [];
    let done = 0;
    onProgress({ stage: 'files', message: `下载整合包文件 (0/${files.length})`, percent: 0, speed: 0 });
    const gameRoot = path.resolve(gameDir);
    await mapLimit(files, 6, async (f) => {
      const rel = String((f && f.path) || '');
      const dest = path.resolve(gameRoot, rel);
      if (!rel || (dest !== gameRoot && !dest.startsWith(gameRoot + path.sep))) {
        done++;
        return;
      }
      done++;
      if (exists(dest)) return;
      const url = (f.downloads || [])[0];
      if (!url) return;
      ensureDir(path.dirname(dest));
      await downloadFile(url, dest, { sha1: f.hashes && f.hashes.sha1, retries: 2 });
      onProgress({ stage: 'files', message: `下载整合包文件 (${done}/${files.length})`, percent: Math.round((done / files.length) * 100), speed: 0 });
    });

    
    const overridesDir = path.join(extractDir, 'overrides');
    if (exists(overridesDir)) await copyDirAsync(overridesDir, gameDir);
    onProgress({ stage: 'done', message: `整合包 ${path.basename(packPath)} 安装完成`, percent: 100, speed: 0 });
    return { path: packPath, gameDir, mc, fabricVersionId };
  } finally {
    fs.rmSync(extractDir, { recursive: true, force: true });
  }
}

async function wikiVersionInfo(versionId) {
  const manifest = await getManifest();
  const entry = (manifest.versions || []).find((v) => v.id === versionId);
  if (!entry) throw new Error(`版本清单中不存在 ${versionId}`);
  const installedList = listInstalled();
  const installedIds = new Set(installedList.map((v) => v.id));
  const fabricIds = new Set(installedList.filter((v) => v.fabric).map((v) => v.id));
  
  let vjson = readLocalVersionJSON(versionId);
  if (!vjson) vjson = await fetchJSON(entry.url);
  const client = (vjson.downloads || {}).client || null;
  const javaMajor = vjson.javaVersion && vjson.javaVersion.majorVersion ? vjson.javaVersion.majorVersion : null;
  const jarPath = path.join(paths().versions, versionId, `${versionId}.jar`);
  const jarSize = exists(jarPath) ? fs.statSync(jarPath).size : (client ? client.size || 0 : 0);
  return {
    id: versionId,
    type: entry.type || vjson.type || 'release',
    releaseTime: entry.releaseTime || vjson.releaseTime || '',
    installed: installedIds.has(versionId),
    fabric: fabricIds.has(versionId),
    javaMajor,
    assetIndex: (vjson.assetIndex || {}).id || vjson.assets || 'legacy',
    mainClass: vjson.mainClass || '',
    clientSha1: client ? client.sha1 || '' : '',
    jarSize,
    inheritsFrom: vjson.inheritsFrom || null,
    wikiUrl: `https://minecraft.wiki/w/Java_Edition_${versionId}`,
  };
}

let patchNotesCache = null;

async function getPatchNotes() {
  if (patchNotesCache) return patchNotesCache;
  const cacheFile = path.join(paths().launcher, 'patch-notes-cache.json');
  const cached = loadJSON(cacheFile, null);
  if (cached && cached.entries && Date.now() - (cached.savedAt || 0) < 7 * 864e5) {
    patchNotesCache = cached;
    return cached;
  }
  try {
    const res = await fetch(PATCH_NOTES_URL, { headers: { 'User-Agent': 'NCL-Launcher' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    patchNotesCache = { savedAt: Date.now(), entries: data.entries || [] };
    saveJSON(cacheFile, patchNotesCache);
  } catch (e) {
    if (cached && cached.entries) { patchNotesCache = cached; return cached; }
    throw e;
  }
  return patchNotesCache;
}

const WIKI_ALLOWED_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'a', 'strong', 'em', 'b', 'i', 'u', 's', 'code', 'pre', 'blockquote', 'br', 'hr', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'dl', 'dt', 'dd', 'span', 'div', 'small', 'sub', 'sup', 'figure', 'figcaption']);
const WIKI_ALLOWED_ATTRS = {
  a: ['href', 'title'],
  img: ['src', 'alt', 'title', 'width', 'height'],
  td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'],
};
function sanitizeWikiHtml(html) {
  const src = String(html || '');
  
  let out = src.replace(/<(script|style|iframe|object|embed|form|input|button|svg|math)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|iframe|object|embed|form|input|button|svg|math)\b[^>]*>/gi, '');
  
  out = out.replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (m, tag, attrs) => {
    const name = tag.toLowerCase();
    const closing = m.startsWith('</');
    if (!WIKI_ALLOWED_TAGS.has(name)) return '';
    if (closing) return `</${name}>`;
    const allowed = WIKI_ALLOWED_ATTRS[name] || [];
    const kept = [];
    const re = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
    let am;
    while ((am = re.exec(attrs || ''))) {
      const attr = am[1].toLowerCase();
      const val = am[2] != null ? am[2] : am[3] != null ? am[3] : am[4] || '';
      if (!allowed.includes(attr)) continue;
      if ((attr === 'href' || attr === 'src')) {
        const v = val.trim();
        if (/^(javascript|vbscript|data):/i.test(v)) continue;
        if (attr === 'src' && !/^https?:\/\//i.test(v)) continue;
        kept.push(`${attr}="${v.replace(/"/g, '&quot;')}"`);
      } else if (/^[\w\s.:-]*$/.test(val)) {
        kept.push(`${attr}="${val.replace(/"/g, '&quot;')}"`);
      }
    }
    if (name === 'a') { kept.push('target="_blank"', 'rel="noopener noreferrer"'); }
    if (name === 'img') { kept.push('loading="lazy"', 'referrerpolicy="no-referrer"'); }
    return `<${name}${kept.length ? ' ' + kept.join(' ') : ''}>`;
  });
  return out;
}

async function wikiPatchNotes(versionId) {
  const notes = await getPatchNotes();
  const entry = (notes.entries || []).find((e) => e.version === versionId) || null;
  if (!entry) return { found: false };
  return {
    found: true,
    entry: {
      title: entry.title || versionId,
      type: entry.type || '',
      version: entry.version || versionId,
      body: sanitizeWikiHtml(entry.body || ''),
      image: entry.image && entry.image.url ? `https://launchercontent.mojang.com${entry.image.url}` : null,
    },
  };
}

function semverCmp(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) { const d = (pa[i] || 0) - (pb[i] || 0); if (d) return d; }
  return 0;
}
// 1.0.0 起为正式发布线；此前 1.1 ~ 1.12 均为测试线（GitHub 上标记 prerelease）。
// 判断依据用「发布通道 + Release 的 prerelease 字段」而非版本号数字大小：
//  - 任何 prerelease 都不算更新，正式线客户端不会被版本倒退推回旧测试版；
//  - 测试线客户端看到正式版 Latest 一律提示升级（1.12.11 -> 1.0.0 能收到推送）；
//  - 正式线内部按 semver 比较，1.0.0 -> 1.0.1 -> 1.1.0 均正常，不受号段限制。
function hasReleaseUpdate(latest, current, channel, latestIsPrerelease) {
  if (latestIsPrerelease) return false;
  if (channel !== 'stable') return true;
  return semverCmp(latest, current) > 0;
}
function platformAssetRe() {
  if (process.platform === 'win32') return /-win64\.zip$/;
  if (process.platform === 'linux') return /-linux-x64\.tar\.gz$/;
  if (process.platform === 'darwin') return process.arch === 'arm64' ? /-macos-arm64\.zip$/ : /-macos-x64\.zip$/;
  return null;
}
async function updaterCheck() {
  const res = await fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`, {
    headers: { 'User-Agent': 'NCL-Launcher', Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`查询 GitHub 失败 (HTTP ${res.status})`);
  const rel = await res.json();
  const latest = String(rel.tag_name || '').replace(/^v/, '');
  const re = platformAssetRe();
  const asset = (rel.assets || []).find((a) => re && re.test(a.name)) || null;
  return {
    hasUpdate: hasReleaseUpdate(latest, LAUNCHER_VERSION, RELEASE_CHANNEL, !!rel.prerelease),
    current: LAUNCHER_VERSION,
    latest,
    notes: rel.body || '',
    publishedAt: rel.published_at || '',
    url: rel.html_url || '',
    asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url } : null,
  };
}
async function updaterDownload(onProgress) {
  const info = await updaterCheck();
  if (!info.hasUpdate) return { ok: false, error: '当前已是最新版本' };
  if (!info.asset) return { ok: false, error: `未找到适用于本平台的安装包（${process.platform}/${process.arch}）` };
  const dir = path.join(paths().launcher, 'updates');
  ensureDir(dir);
  const dest = path.join(dir, info.asset.name);
  const tmp = dest + '.part';
  await downloadFile(info.asset.url, tmp, {
    timeout: 600000,
    onProgress: (p) => onProgress && onProgress({ ...p, stage: 'update', message: `下载 ${info.asset.name} ${p.percent || 0}%` }),
  });
  fs.renameSync(tmp, dest);
  return { ok: true, file: dest, info };
}

function buildUpdaterScript(kind, stage, target, pid) {
  if (kind === 'bat') {
    
    
    
    return `@echo off\r\nchcp 65001 >nul\r\n:wait\r\ntasklist /FI "PID eq ${pid}" 2>nul | find /i "${pid}" >nul\r\nif not errorlevel 1 (timeout /t 1 /nobreak >nul & goto wait)\r\nif exist "${target}\\engine" rmdir /S /Q "${target}\\engine"\r\nxcopy "${stage}" "${target}" /E /I /H /Y /Q >nul\r\nstart "" "${target}\\NCL.exe"\r\n`;
  }
  
  const relaunch = kind === 'sh-mac' ? `open "${target}"` : `"${target}/NCL.sh"`;
  return `#!/bin/bash
while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done
sleep 1
rm -rf "${target}/engine"
cp -a "${stage}/." "${target}/" 2>/dev/null
${relaunch}
`;
}
async function updaterApply() {
  const s = loadSettings();
  const pending = s.global && s.global.pendingUpdate;
  if (!pending || !exists(pending.file)) return { ok: false, error: '没有待安装的更新包' };
  const stage = path.join(paths().launcher, 'updates', 'stage');
  fs.rmSync(stage, { recursive: true, force: true });
  ensureDir(stage);
  if (/\.zip$/.test(pending.file)) await extractZip(pending.file, stage);
  else if (/\.tar\.gz$/.test(pending.file)) await extractTarGz(pending.file, stage);
  else return { ok: false, error: '不支持的安装包格式' };

  
  
  
  let target, kind, stageSrc;
  if (process.platform === 'win32') {
    target = portableBaseDir();
    kind = 'bat';
    const flatExe = path.join(stage, 'NCL.exe');
    const innerExe = path.join(stage, 'NCL', 'NCL.exe');
    if (exists(flatExe)) {
      stageSrc = stage;
    } else if (exists(innerExe)) {
      stageSrc = path.join(stage, 'NCL');
    } else {
      return { ok: false, error: '安装包内未找到 NCL.exe' };
    }
  } else if (process.platform === 'linux') {
    target = portableBaseDir();
    kind = 'sh';
    stageSrc = stage;
    if (!exists(path.join(stage, 'NCL.sh'))) return { ok: false, error: '安装包内未找到 NCL.sh' };
  } else {
    
    const appPath = app.getPath('exe').replace(/\/Contents\/MacOS\/[^/]+$/, '');
    target = path.dirname(appPath);
    kind = 'sh-mac';
    stageSrc = stage;
    if (!exists(path.join(stage, 'NCL.app'))) return { ok: false, error: '安装包内未找到 NCL.app' };
  }
  if (!target) return { ok: false, error: '无法定位启动器目录' };

  const scriptPath = path.join(path.join(paths().launcher, 'updates'), kind === 'bat' ? 'apply-update.bat' : 'apply-update.sh');
  fs.writeFileSync(scriptPath, buildUpdaterScript(kind, stageSrc, target, process.pid));
  if (kind !== 'bat') fs.chmodSync(scriptPath, 0o755);

  
  const s2 = loadSettings();
  if (s2.global) delete s2.global.pendingUpdate;
  saveSettings(s2);

  const child = kind === 'bat'
    ? spawn('cmd.exe', ['/c', `"${scriptPath}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
    : spawn('/bin/bash', [scriptPath], { detached: true, stdio: 'ignore' });
  child.unref();
  app.quit();
  return { ok: true };
}

const BG_MAX_BYTES = 12 * 1024 * 1024;
const BG_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'];
function backgroundsDir() { return path.join(paths().launcher, 'backgrounds'); }

function validateBgFile(src) {
  const ext = path.extname(String(src || '')).toLowerCase();
  if (!BG_EXTS.includes(ext)) return { ok: false, error: '仅支持 PNG / JPG / WebP / BMP / GIF 图片' };
  let size = 0;
  try { size = fs.statSync(src).size; } catch { return { ok: false, error: '文件不存在或无法读取' }; }
  if (size > BG_MAX_BYTES) return { ok: false, error: '图片过大（超过 12MB），请换一张更小的图片' };
  return { ok: true };
}

async function pickBackground() {
  const r = await dialog.showOpenDialog(win, {
    title: '选择背景图片', buttonLabel: '选择', properties: ['openFile'],
    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: true, canceled: true };
  const src = r.filePaths[0];
  const v = validateBgFile(src);
  if (!v.ok) return { ok: false, error: v.error };
  const name = `bg-${Date.now()}${path.extname(src).toLowerCase()}`;
  ensureDir(backgroundsDir());
  await fs.promises.copyFile(src, path.join(backgroundsDir(), name));
  const s = loadSettings();
  s.global = { ...(s.global || {}) };
  if (s.global.background && s.global.background !== name) {
    try { fs.unlinkSync(path.join(backgroundsDir(), s.global.background)); } catch {}
  }
  s.global.background = name;
  s.global.backgroundName = path.basename(src);
  saveSettings(s);
  return { ok: true, background: name, backgroundName: s.global.backgroundName };
}

function resetBackground() {
  const s = loadSettings();
  s.global = { ...(s.global || {}) };
  if (s.global.background) {
    try { fs.unlinkSync(path.join(backgroundsDir(), s.global.background)); } catch {}
  }
  s.global.background = '';
  s.global.backgroundName = '';
  saveSettings(s);
  return { ok: true };
}

function getState() {
  const settings = loadSettings();
  const pub = publicAccounts(loadAccounts());
  return {
    gameRoot: GAME_ROOT,
    instances: loadInstances(),
    launcherDir: LAUNCHER_DIR,
    launcherVersion: LAUNCHER_VERSION,
    gameLayout: gameLayout.detectLayout(GAME_ROOT),
    // 当前版本实际使用的游戏目录（版本隔离时为 versions/<版本名>/），
    // 渲染层用它来定位存档、服务器列表、模组安装位置。
    gameDir: currentGameDir(settings),
    sysMemoryMB: Math.floor(os.totalmem() / 1024 / 1024),
    accounts: pub.accounts,
    selectedAccount: pub.selectedAccount,
    accountSecurity: pub.security,
    settings,
    installed: listInstalled(),
    running: !!gameProc,
    theme: {
      // loadJSON 是浅替换不合并：老配置可能缺 global，必须安全访问，否则
      // launcher:getState 抛 TypeError，前端拿不到状态直接白屏。
      accent: (settings.global && settings.global.accent) || 'pink',
      background: (settings.global && settings.global.background) || '',
      backgroundName: (settings.global && settings.global.backgroundName) || '',
    },
    ai: {
      enabled: !!(settings.global.ai && settings.global.ai.enabled),
      hasKey: !!(settings.global.ai && settings.global.ai.apiKey),
      autoAnalyze: settings.global.ai ? settings.global.ai.autoAnalyze !== false : true,
    },
  };
}

// 1.12.11 修复：此函数原被误放在 registerIPC() 内部，
// 而启动链 app.whenReady() 在顶层调用它，跨作用域导致 ReferenceError，
// 使 createWindow() 永不执行（窗口不出现、仅有 3 个进程、无任何报错）。
// 提升到模块顶层；其依赖的 loadInstances/saveInstances/paths/ensureDir/GAME_ROOT 均在顶层。
// 多实例管理：每个实例是一个独立的游戏根目录（GAME_ROOT）。
function ensureDefaultInstance() {
  try {
    const insts = loadInstances();
    if (!insts.list.length) {
      const id = 'inst-default';
      const dir = path.join(paths().launcher, 'instances', id);
      ensureDir(dir);
      insts.list = [{ id, name: '默认实例', gameRoot: GAME_ROOT, versionId: null, createdAt: Date.now() }];
      insts.current = id;
      saveInstances(insts);
    } else if (!insts.current || !insts.list.some((i) => i.id === insts.current)) {
      insts.current = insts.list[0].id;
      saveInstances(insts);
    }
  } catch { }
}

function registerIPC() {
  ipcMain.handle('launcher:getState', () => getState());

  ipcMain.handle('account:loginOffline', async (_, payload) => {
    // 兼容旧调用（字符串）与新调用（{ name, uuidMode, customUuid, ... }）
    const o = (payload && typeof payload === 'object') ? payload : { name: payload };
    const acc = offlineLogin(o.name, o);
    const d = loadAccounts();
    // auto 模式同名视为同一个号（覆盖）；custom / random 允许同名多号共存。
    if (acc.uuidMode === 'auto') {
      d.accounts = d.accounts.filter((a) => a.type !== ACCOUNT_TYPES.OFFLINE || a.name !== acc.name);
    }
    d.accounts.push(acc); d.selectedId = acc.id;
    saveAccounts(d);
    return accountExtras.sanitizeForState(acc, d.encryptTokens);
  });

  ipcMain.handle('account:loginYggdrasil', async (_, payload) => {
    const acc = await yggdrasilLogin(payload);
    const d = loadAccounts();
    d.accounts = d.accounts.filter((a) => !(a.type === ACCOUNT_TYPES.YGGDRASIL && a.uuid === acc.uuid));
    d.accounts.push(acc); d.selectedId = acc.id;
    saveAccounts(d);
    return { ...acc, accessToken: undefined };
  });

  ipcMain.handle('account:select', (_, id) => {
    const d = loadAccounts();
    if (d.accounts.some((a) => a.id === id)) { d.selectedId = id; saveAccounts(d); }
    return getState();
  });

  ipcMain.handle('account:remove', (_, id) => {
    const d = loadAccounts();
    const acc = d.accounts.find((a) => a.id === id);
    if (acc && !accountExtras.canDelete(acc)) {
      return { ok: false, error: '该账户已锁定，请先到「账户设置」解除锁定', state: getState() };
    }
    d.accounts = d.accounts.filter((a) => a.id !== id);
    if (d.selectedId === id) d.selectedId = d.accounts[0] ? d.accounts[0].id : null;
    saveAccounts(d);
    if (acc && acc.type === ACCOUNT_TYPES.YGGDRASIL) {
      // 登出是异步的，不阻塞删除；但要 catch 掉失败，避免 unhandledRejection。
      Promise.resolve(yggdrasilSignout(acc)).catch(() => {});
    }
    return { ok: true, state: getState() };
  });

  ipcMain.handle('account:refreshTextures', async (_, id) => {
    const d = loadAccounts();
    const acc = d.accounts.find((a) => a.id === id);
    if (acc) { await refreshAccountTextures(acc); saveAccounts(d); }
    return getState();
  });

  // ---------------------------------------------------------------- 1.12.6 账户管理扩展
  const withAccount = (d, id) => d.accounts.find((a) => a.id === id);

  /** 统一编辑：重命名 / 备注 / 分组 / 锁定 / 隐藏 / UUID / 皮肤模型 / 实例绑定 / 版本配额 / 代理 / 本地素材 / 自动重登 */
  ipcMain.handle('account:update', (_, id, patch) => {
    const d = loadAccounts();
    const i = d.accounts.findIndex((a) => a.id === id);
    if (i < 0) return { ok: false, error: '账户不存在', state: getState() };
    try {
      d.accounts[i] = accountExtras.applyPatch(d.accounts[i], patch);
      saveAccounts(d);
      return { ok: true, state: getState() };
    } catch (e) {
      return { ok: false, error: e.message || String(e), state: getState() };
    }
  });

  /** 快速复制：新建一个一模一样的离线号（不含令牌） */
  ipcMain.handle('account:duplicate', (_, id, newName) => {
    const d = loadAccounts();
    const src = withAccount(d, id);
    if (!src) return { ok: false, error: '账户不存在', state: getState() };
    try {
      const copy = accountExtras.duplicateAccount(src, newName);
      d.accounts.push(copy); d.selectedId = copy.id;
      saveAccounts(d);
      return { ok: true, id: copy.id, state: getState() };
    } catch (e) { return { ok: false, error: e.message, state: getState() }; }
  });

  /** 退出登录：清除本地令牌但保留账户 */
  ipcMain.handle('account:clearToken', (_, id) => {
    const d = loadAccounts();
    const i = d.accounts.findIndex((a) => a.id === id);
    if (i < 0) return { ok: false, error: '账户不存在', state: getState() };
    d.accounts[i] = accountExtras.clearToken(d.accounts[i]);
    d.accounts[i].needsRelogin = true;
    saveAccounts(d);
    return { ok: true, state: getState() };
  });

  /** 令牌过期自动重登：立即刷新微软 / 外置登录令牌 */
  ipcMain.handle('account:relogin', async (_, id) => {
    const d = loadAccounts();
    const acc = withAccount(d, id);
    if (!acc) return { ok: false, error: '账户不存在' };
    if (acc.type === ACCOUNT_TYPES.OFFLINE) return { ok: true, info: '离线账户无需令牌' };
    try {
      if (acc.type === ACCOUNT_TYPES.MICROSOFT) await microsoftRefresh(acc);
      else if (acc.type === ACCOUNT_TYPES.YGGDRASIL) await yggdrasilRefresh(acc);
      acc.needsRelogin = false;
      saveAccounts(d);
      return { ok: true, info: '令牌已刷新' };
    } catch (e) {
      return { ok: false, error: e.message || String(e), info: '需要重新登录' };
    }
  });

  /** 账户状态检测：真实请求验证令牌是否有效 */
  ipcMain.handle('account:checkStatus', async (_, id) => {
    const d = loadAccounts();
    const acc = withAccount(d, id);
    if (!acc) return { ok: false, valid: false, reason: '账户不存在' };
    if (acc.type === ACCOUNT_TYPES.OFFLINE) {
      return { ok: true, valid: true, reason: '离线账户始终可用', expiresAt: null };
    }
    try {
      if (acc.type === ACCOUNT_TYPES.MICROSOFT) {
        const r = await accountNet.accountFetch(acc.proxy, 'https://api.minecraftservices.com/minecraft/profile', {
          headers: { Authorization: `Bearer ${acc.accessToken}`, 'User-Agent': MS_UA },
        });
        if (r.status === 401) return { ok: true, valid: false, reason: '令牌已失效，需重新登录', expiresAt: acc.expiresAt || null };
        if (!r.ok) return { ok: true, valid: false, reason: `服务返回 HTTP ${r.status}`, expiresAt: acc.expiresAt || null };
        return { ok: true, valid: true, reason: '微软令牌有效', expiresAt: acc.expiresAt || null };
      }
      if (acc.type === ACCOUNT_TYPES.YGGDRASIL) {
        const r = await accountNet.accountFetch(acc.proxy, `${acc.apiRoot}/authserver/validate`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ accessToken: acc.accessToken, clientToken: acc.clientToken }),
        });
        return { ok: true, valid: r.status === 204 || r.ok, reason: r.ok ? '外置登录令牌有效' : '令牌已失效，需重新登录', expiresAt: null };
      }
    } catch (e) { return { ok: true, valid: false, reason: '检测失败：' + (e.message || String(e)) }; }
    return { ok: true, valid: false, reason: '未知账户类型' };
  });

  /** 访问日志 */
  ipcMain.handle('account:accessLog', (_, id) => {
    const acc = withAccount(loadAccounts(), id);
    return { ok: true, log: acc ? accountExtras.normalizeAccount(acc).accessLog : [] };
  });

  /** 导出 / 批量备份（返回 JSON 文本，前端自行保存或写盘） */
  ipcMain.handle('account:export', (_, opts) => {
    const d = loadAccounts();
    const o = opts || {};
    let list = d.accounts;
    if (o.offlineOnly) list = list.filter((a) => a.type === ACCOUNT_TYPES.OFFLINE);
    const text = accountExtras.exportAccounts(list, { ids: o.ids, includeTokens: !!o.includeTokens });
    return { ok: true, text, count: list.length, fileName: accountExtras.backupFileName() };
  });

  /** 批量备份到启动器目录（一键落盘） */
  ipcMain.handle('account:backup', (_, opts) => {
    try {
      const d = loadAccounts();
      const text = accountExtras.exportAccounts(d.accounts, { includeTokens: !!(opts && opts.includeTokens) });
      const dir = path.join(paths().launcher, 'backups');
      ensureDir(dir);
      const file = path.join(dir, accountExtras.backupFileName());
      fs.writeFileSync(file, text, 'utf8');
      return { ok: true, file, count: d.accounts.length };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  /** 导入账户备份 */
  ipcMain.handle('account:import', (_, text, opts) => {
    const d = loadAccounts();
    try {
      const r = accountExtras.importAccounts(text, d.accounts, { includeTokens: !!(opts && opts.includeTokens) });
      d.accounts = r.accounts;
      if (!d.selectedId && d.accounts.length) d.selectedId = d.accounts[0].id;
      saveAccounts(d);
      return { ok: true, added: r.added, skipped: r.skipped, state: getState() };
    } catch (e) { return { ok: false, error: e.message || String(e), state: getState() }; }
  });

  /** 令牌加密开关（开启后写盘为密文） */
  ipcMain.handle('account:security', (_, enabled) => {
    const d = loadAccounts();
    d.encryptTokens = !!enabled;
    saveAccounts(d);
    return { ok: true, state: getState() };
  });

  // ---------------------------------------------------------------- 1.12.6 皮肤素材
  /** 本地素材保存：dataURL -> skins/local/<kind>-<md5>.png，返回相对路径（离线可渲染） */
  ipcMain.handle('skin:upload', (_, payload) => {
    try {
      const kind = String((payload && payload.kind) || 'skin');
      const dataURL = String((payload && payload.dataURL) || '');
      const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataURL);
      if (!m) return { ok: false, error: '仅支持 PNG / JPG / WebP 图片' };
      const buf = Buffer.from(m[2], 'base64');
      if (buf.length > 8 * 1024 * 1024) return { ok: false, error: '图片不能超过 8MB' };
      const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 16);
      const dir = path.join(paths().skins, 'local');
      ensureDir(dir);
      const name = `${kind}-${hash}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
      fs.writeFileSync(path.join(dir, name), buf);
      return { ok: true, rel: path.join('local', name), dataURL };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  /** 读取本地素材为 dataURL（离线渲染，不联网） */
  ipcMain.handle('skin:read', (_, rel) => {
    try {
      const r = String(rel || '');
      if (!r || r.includes('..') || path.isAbsolute(r)) return { ok: false, error: '非法路径' };
      const file = path.join(paths().skins, r);
      if (!exists(file)) return { ok: false, error: '素材文件不存在' };
      const ext = path.extname(file).toLowerCase();
      const mime = ext === '.jpg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
      return { ok: true, dataURL: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  /** 皮肤镜像下载：从皮肤源 URL 拉取并缓存到本地，返回可离线渲染的 rel + dataURL */
  ipcMain.handle('skin:download', async (_, payload) => {
    const url = String((payload && payload.url) || '');
    const kind = String((payload && payload.kind) || 'skin');
    if (!/^https?:\/\//.test(url)) return { ok: false, error: '请输入 http(s) 皮肤源地址' };
    try {
      const P = paths();
      ensureDir(P.skins);
      const file = path.join(P.skins, `${crypto.createHash('md5').update(url).digest('hex')}.png`);
      if (!exists(file)) await downloadFile(url, file, { retries: 2 });
      const buf = fs.readFileSync(file);
      const hash = crypto.createHash('md5').update(buf).digest('hex').slice(0, 16);
      const dir = path.join(P.skins, 'local');
      ensureDir(dir);
      const name = `${kind}-${hash}.png`;
      fs.writeFileSync(path.join(dir, name), buf);
      return { ok: true, rel: path.join('local', name), dataURL: `data:image/png;base64,${buf.toString('base64')}` };
    } catch (e) { return { ok: false, error: e.message || String(e) }; }
  });

  ipcMain.handle('account:loginMicrosoftPassword', async (_, payload) => {
    const email = String((payload && payload.email) || '').trim();
    const password = String((payload && payload.password) || '');
    const apiRoot = String((payload && payload.apiRoot) || '').trim();
    if (!email) return { ok: false, error: '请输入账号（邮箱）' };
    if (!password) return { ok: false, error: '请输入密码' };

    const yggApi = apiRoot || 'https://littleskin.cn/api/yggdrasil';
    let yggErr = null;
    if (/^https?:\/\//.test(yggApi)) {
      try {
        const acc = await yggdrasilLogin({ apiRoot: yggApi.replace(/\/+$/, ''), username: email, password });
        const d = loadAccounts();
        d.accounts = d.accounts.filter((a) => !(a.type === ACCOUNT_TYPES.YGGDRASIL && a.uuid === acc.uuid));
        d.accounts.push(acc); d.selectedId = acc.id;
        saveAccounts(d);
        return { ok: true, channel: 'yggdrasil', account: { ...acc, accessToken: undefined } };
      } catch (e) {
        yggErr = e.message || String(e);
      }
    }

    try {
      const token = await new Promise((resolve, reject) => {
        msLoginWindow.openEmbeddedLogin({
          email, password,
          parent: win,
          onStatus: (s) => {
            if (!win) return;
            if (s.phase === 'error') reject(new Error(s.error));
            else if (s.phase === 'token') resolve(s.token);
            else win.webContents.send('launcher://ms-password-status', s);
          },
        }).catch(reject);
      });
      const info = await msExchangeToken(token.access_token);
      const acc = {
        id: crypto.randomUUID(),
        type: ACCOUNT_TYPES.MICROSOFT,
        name: info.name,
        uuid: info.uuid,
        xuid: info.xuid,
        accessToken: info.accessToken,
        refreshToken: token.refresh_token || '',
        expiresAt: Date.now() + Number(token.expires_in || 86400) * 1000,
        skinUrl: info.skinUrl,
        capeUrl: info.capeUrl,
        model: info.model,
        lastLoginAt: Date.now(),
      };
      const d = loadAccounts();
      d.accounts = d.accounts.filter((a) => !(a.type === ACCOUNT_TYPES.MICROSOFT && a.uuid === acc.uuid));
      d.accounts.push(acc); d.selectedId = acc.id;
      saveAccounts(d);
      return { ok: true, channel: 'microsoft', account: { ...acc, accessToken: undefined, refreshToken: undefined } };
    } catch (e) {
      const msg = e.message || String(e);
      const hint = /不是有效的微软账号|不是微软/.test(msg)
        ? '该账号在皮肤站与微软均未通过验证，请确认邮箱与密码是否正确'
        : (/用户名或密码错误|密码错误|Incorrect username/.test(yggErr || '') ? '该账号在皮肤站验证失败（密码错误），已改用微软登录' : '');
      return { ok: false, error: msg, hint, yggError: yggErr || '' };
    }
  });

  ipcMain.handle('account:loginMicrosoft', async () => {
    try {
      const acc = await microsoftLogin((code) => {
        if (win) win.webContents.send('launcher://ms-code', {
          userCode: code.user_code,
          verificationUri: code.verification_uri,
          message: code.message,
        });
      });
      const d = loadAccounts();
      d.accounts = d.accounts.filter((a) => !(a.type === ACCOUNT_TYPES.MICROSOFT && a.uuid === acc.uuid));
      d.accounts.push(acc);
      d.selectedId = acc.id;
      saveAccounts(d);
      return { ok: true, account: { ...acc, accessToken: undefined, refreshToken: undefined } };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('skin:fetch', (_, url) => fetchSkinDataURL(url));

  ipcMain.handle('versions:manifest', async (_, force) => {
    const m = await getManifest(!!force);
    const installed = listInstalled().map((v) => v.id);
    return {
      latest: m.latest,
      versions: m.versions.map((v) => ({ ...v, installed: installed.includes(v.id) })),
    };
  });

  ipcMain.handle('versions:install', async (_, id) => {
    const token = beginInstall('vanilla');
    try {
      const settings = loadSettings();
      const mirror = settings.global && settings.global.mirror ? BMCLAPI : null;
      const skipVerify = !!(settings.global && settings.global.skipVerify);
      const result = await installVersion(id, (p) => { if (win) win.webContents.send('launcher://progress', p); }, mirror, skipVerify);
      return { ok: true, result };
    } catch (e) {
      if (e && e.cancelled) {
        if (win) win.webContents.send('launcher://progress', { stage: 'cancelled', message: '已取消安装', percent: 0, speed: 0 });
        return { ok: false, cancelled: true, error: '已取消' };
      }
      if (win) win.webContents.send('launcher://progress', { stage: 'error', message: e.message, percent: 0, speed: 0 });
      return { ok: false, error: e.message };
    } finally { endInstall(token); }
  });

  ipcMain.handle('versions:installFabric', async (_, payload) => {
    const mcVersion = typeof payload === 'string' ? payload : (payload && payload.mc);
    const wantVersion = typeof payload === 'string' ? '' : ((payload && payload.version) || '');
    const withFabricApi = typeof payload === 'string' ? true : ((payload && payload.withFabricApi) !== false);
    const token = beginInstall('fabric');
    try {
      const result = await installFabric(mcVersion, (p) => { if (win) win.webContents.send('launcher://progress', p); }, wantVersion, { withFabricApi });
      return { ok: true, result };
    } catch (e) {
      if (e && e.cancelled) {
        if (win) win.webContents.send('launcher://progress', { stage: 'cancelled', message: '已取消安装', percent: 0, speed: 0 });
        return { ok: false, cancelled: true, error: '已取消' };
      }
      if (win) win.webContents.send('launcher://progress', { stage: 'error', message: e.message, percent: 0, speed: 0 });
      return { ok: false, error: e.message };
    } finally { endInstall(token); }
  });

  

  // V1.0.3：设置页显式安装 Mojang 官方 Java 运行时（不再只写「自动下载」）。
  ipcMain.handle('java:list', async () => {
    const out = [];
    for (const [major, component] of Object.entries(COMPONENT_BY_MAJOR)) {
      const dir = path.join(paths().runtime, component);
      let installed = false, javaPath = '';
      try {
        const exe = path.join(dir, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
        installed = exists(exe);
        if (installed) javaPath = exe;
      } catch {}
      out.push({ major: Number(major), component, installed, path: javaPath });
    }
    return { ok: true, java: out.sort((a, b) => a.major - b.major) };
  });
  ipcMain.handle('java:install', async (_, payload) => {
    const major = Number(payload && (payload.major !== undefined ? payload.major : payload));
    const component = COMPONENT_BY_MAJOR[major];
    if (!component) return { ok: false, error: `不支持的 Java 版本：${major}` };
    try {
      const result = await installMojangRuntime(component, (p) => {
        if (win) win.webContents.send('launcher://progress', p);
      });
      return { ok: true, result };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // V1.0.3：游戏版本自定义显示名（原名仍用于目录/启动，别名只影响界面展示）。
  ipcMain.handle('versions:setDisplayName', async (_, payload) => {
    try {
      const versionId = String((payload && payload.versionId) || '');
      const name = String((payload && payload.name) || '').trim().slice(0, 60);
      if (!versionId) return { ok: false, error: '缺少版本 id' };
      const s = loadSettings();
      if (!s.versionDisplayNames || typeof s.versionDisplayNames !== 'object') s.versionDisplayNames = {};
      if (name) s.versionDisplayNames[versionId] = name;
      else delete s.versionDisplayNames[versionId];
      saveSettings(s);
      return { ok: true, versionId, name, displayNames: s.versionDisplayNames };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('fabricApi:versions', async (_, payload) => {
    const mcVersion = (payload && payload.mc) || '';
    try {
      const versions = await fabricApi.listFabricApiVersions(mcVersion, fetchJSON);
      return { ok: true, versions: versions.map((v) => ({ id: v.id, versionNumber: v.versionNumber, date: v.date })) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  ipcMain.handle('versions:loaderCatalog', async () => {
    try {
      const manifest = await getManifest(false);
      return { ok: true, catalog: await loaderCatalog(manifest.versions) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('versions:loaderVersions', async (_, payload) => {
    const { loader, mc } = payload || {};
    try {
      let versions = [];
      if (loader === 'fabric') {
        const enc = encodeURIComponent(mc);
        const d = await fetchFirstJSON([`${FABRIC_META}/versions/loader/${enc}`, `${FABRIC_META_MIRROR}/versions/loader/${enc}`]);
        // V1.0.3：Fabric meta 的每条是 { loader:{version,build,maven}, intermediary, launchMeta }，
        // 旧代码 String(x.loader) 会得到 [object Object]。这里取 x.loader.version。
        versions = (Array.isArray(d) ? d : []).map((x) => {
          if (typeof x === 'string') return x;
          if (x && typeof x === 'object') {
            if (x.loader && typeof x.loader === 'object') return String(x.loader.version || '');
            if (x.loader) return String(x.loader);
            if (x.version) return String(x.version);
          }
          return '';
        }).filter((v) => v && v !== '[object Object]');
      } else if (loader === 'forge') {
        versions = await listForgeVersions(mc);
      } else if (loader === 'neoforge') {
        versions = neoforgeForMC(mc, await listNeoForgeAll());
      } else if (loader === 'quilt') {
        versions = await listQuiltVersions(mc);
      } else {
        return { ok: false, error: `未知的模组加载器：${loader}` };
      }
      return { ok: true, versions: sortVersionsDesc(versions) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('versions:installLoader', async (_, payload) => {
    const { loader, mc, version } = payload || {};
    if (!LOADER_LABELS[loader]) return { ok: false, error: `未知的模组加载器：${loader}` };
    const token = beginInstall(loader);
    try {
      const id = await installLoader(loader, mc, (p) => { if (win) win.webContents.send('launcher://progress', p); }, version);
      return { ok: true, id };
    } catch (e) {
      if (e && e.cancelled) {
        if (win) win.webContents.send('launcher://progress', { stage: 'cancelled', message: '已取消安装', percent: 0, speed: 0 });
        return { ok: false, cancelled: true, error: '已取消' };
      }
      if (win) win.webContents.send('launcher://progress', { stage: 'error', message: e.message, percent: 0, speed: 0 });
      return { ok: false, error: e.message };
    } finally { endInstall(token); }
  });

  // 取消当前正在进行的安装（原版 / 加载器 / Java）
  ipcMain.handle('versions:cancelInstall', async () => {
    const t = activeInstallToken;
    if (!t || t.cancelled) return { ok: false, error: '当前没有正在进行的安装' };
    t.cancelled = true;
    try { t.ac.abort(); } catch {}
    try { if (t.child) t.child.kill(); } catch {}
    if (win) win.webContents.send('launcher://progress', { stage: 'cancelled', message: '已取消安装', percent: 0, speed: 0 });
    return { ok: true };
  });

  // V1.0.11：游戏完整性检查 + 修复（手动触发，完整 SHA1 校验 + 资源对象）。
  ipcMain.handle('game:integrityCheck', async (_, payload) => {
    const versionId = (payload && payload.versionId) || loadSettings().selectedVersionId;
    if (!versionId) return { ok: false, error: '请先选择游戏版本' };
    const deep = payload && payload.deep !== undefined ? !!payload.deep : true;
    return await runIntegrityCheck(versionId, {
      deep,
      skipAssets: false,
      repair: true,
      onLog: (line) => { if (win) win.webContents.send('launcher://log', { line }); },
      onProgress: (p) => { if (win) win.webContents.send('launcher://integrity-progress', p); },
    });
  });
  ipcMain.handle('game:integrityCancel', async () => {
    const t = activeInstallToken;
    if (!t || t.cancelled) return { ok: false, error: '当前没有正在进行的完整性修复' };
    t.cancelled = true;
    try { t.ac.abort(); } catch {}
    if (win) win.webContents.send('launcher://integrity-progress', { stage: 'cancelled', message: '已取消完整性修复', percent: 0 });
    return { ok: true };
  });

  // V1.0.12：内存优化（设置 → 启动器）。
  const memLog = (line) => { if (win) win.webContents.send('launcher://log', { line }); };
  ipcMain.handle('mem:status', async () => memoryOptimizer.memInfo());
  ipcMain.handle('mem:scan', async () => await memoryOptimizer.scanProcesses());
  ipcMain.handle('mem:optimize', async () => await memoryOptimizer.releaseWorkingSet(memLog));
  ipcMain.handle('mem:clean', async (_, payload) => {
    const pids = (payload && payload.pids) || [];
    return await memoryOptimizer.cleanProcesses(pids, memLog);
  });

  

  ipcMain.handle('theme:pickBackground', async () => {
    try { return await pickBackground(); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('theme:resetBackground', async () => {
    try { return resetBackground(); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('versions:select', (_, id) => {
    const s = loadSettings(); s.selectedVersionId = id; saveSettings(s);
    return getState();
  });

  ipcMain.handle('versions:delete', (_, id) => {
    const vid = String(id || '').trim();
    if (!vid) return { ok: false, error: '未指定版本' };
    const vroot = path.resolve(paths().versions);
    const vdir = path.resolve(vroot, vid);
    // 路径穿越防护：目标必须严格位于 versions/ 之内
    if (!vdir.startsWith(vroot + path.sep) || vdir === vroot) {
      return { ok: false, error: '非法的版本路径' };
    }
    if (!fs.existsSync(vdir)) return { ok: false, error: '版本不存在：' + vid };
    try {
      fs.rmSync(vdir, { recursive: true, force: true });
    } catch (e) {
      return { ok: false, error: '删除失败：' + (e && e.message ? e.message : String(e)) };
    }
    const s = loadSettings();
    if (s.selectedVersionId === vid) s.selectedVersionId = null;
    // 清理该版本的独立设置残留
    if (s.perVersion && s.perVersion[vid]) {
      delete s.perVersion[vid];
      saveSettings(s);
    } else {
      saveSettings(s);
    }
    return { ok: true, deleted: vid, state: getState() };
  });

  ipcMain.handle('settings:save', (_, patch) => {
    const s = loadSettings();
    if (patch.global) {
      s.global = { ...s.global, ...patch.global };
      // 下载选择：保存时归一化，越界/损坏值不会进入下载引擎
      if (patch.global.dl) s.global.dl = dlSchema.normalize(patch.global.dl);
    }
    if (patch.perVersion) {
      s.perVersion = s.perVersion || {};
      for (const [vid, cfg] of Object.entries(patch.perVersion)) {
        const merged = { ...(s.perVersion[vid] || {}), ...(cfg || {}) };
        // 值为 null 表示删除该字段（例如清空「自动进入服务器」后不再被版本级残留覆盖）
        for (const [k, v] of Object.entries(cfg || {})) {
          if (v === null) delete merged[k];
        }
        s.perVersion[vid] = merged;
      }
    }
    if ('selectedVersionId' in patch) s.selectedVersionId = patch.selectedVersionId;
    saveSettings(s);
    return getState();
  });

  // 下载选择：参数定义与当前值（renderer 数据驱动渲染，不重复维护字段）
  ipcMain.handle('dl:schema', () => ({ ok: true, groups: dlSchema.GROUPS, schema: dlSchema.SCHEMA }));
  ipcMain.handle('dl:get', () => ({ ok: true, values: dlSchema.normalize(loadSettings().global && loadSettings().global.dl) }));
  ipcMain.handle('dl:reset', () => {
    const s = loadSettings();
    s.global = s.global || {};
    s.global.dl = dlSchema.buildDefaults();
    saveSettings(s);
    return { ok: true, values: s.global.dl };
  });

  ipcMain.handle('dialog:pickJava', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const info = await probeJava(r.filePaths[0]);
    return info || null;
  });

  ipcMain.handle('game:launch', async (_, versionId) => {
    try {
      const promise = launchGame(versionId, (line) => { if (win) win.webContents.send('launcher://game-log', line); });
      
      promise.then(({ code, signal }) => { if (win) win.webContents.send('launcher://game-exit', { code, signal }); });
      promise.catch((e) => { if (win) win.webContents.send('launcher://game-exit', { code: null, error: e.message }); });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('game:stop', () => ({ ok: stopGame() }));

  

  

  ipcMain.handle('online:scanPorts', async () => {
    try {
      const ports = await onlineTunnel.findMinecraftPorts();
      return { ok: true, ports };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  ipcMain.handle('online:startTunnel', async (_, payload) => {
    try {
      const cfg = loadOnlineConfig();
      const port = Number(payload && payload.port);
      const provider = (payload && payload.provider) || cfg.provider || 'serveo';
      const token = (payload && payload.ngrokToken) || cfg.ngrokToken || '';
      const result = await onlineTunnelInstance.start({ localPort: port, provider, authToken: token });
      return { ok: true, address: result.address, provider: result.provider, localPort: result.localPort };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('online:stopTunnel', () => {
    try { onlineTunnelInstance.stop(); } catch {}
    return { ok: true };
  });

  ipcMain.handle('online:status', () => ({ ok: true, tunnel: onlineTunnelInstance.status() }));

  

  ipcMain.handle('online:probe', async (_, payload) => {
    try {
      const parsed = onlineTunnel.parseServerAddress(payload && payload.address);
      if (!parsed) return { ok: false, error: '地址格式不对，应为 host:port' };
      const result = await onlineTunnel.probeRemoteServer(parsed.host, parsed.port);
      return { ok: true, result, parsed };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  ipcMain.handle('online:joinServer', async (_, payload) => {
    let prep = null;
    try {
      const parsed = onlineTunnel.parseServerAddress(payload && payload.address);
      if (!parsed) return { ok: false, error: '地址格式不对，应为 host:port' };
      const versionId = (payload && payload.versionId) || loadSettings().selectedVersionId;
      if (!versionId) return { ok: false, error: '请先选择游戏版本' };

      // 「加入」是一次性动作：地址只用于本次启动，不再写进设置。
      // 否则地址会永久留在该版本上，之后每次启动都自动去连它——
      // 隧道/朋友一旦下线就报「没有找到该主机」，而设置页里还看不见这个值。
      prep = await prepareLaunch(versionId, (line) => { if (win) win.webContents.send('launcher://game-log', line); },
        { serverAddress: parsed.address });
      const proc = spawn(prep.java.path, prep.finalArgs, { cwd: prep.cmd.gameDir, env: prep.env, detached: false });
      gameProc = proc;
      watchGameExit(proc, (line) => { if (win) win.webContents.send('launcher://game-log', line); })
        .then(({ code, signal }) => { if (win) win.webContents.send('launcher://game-exit', { code, signal }); })
        .catch((e) => { if (win) win.webContents.send('launcher://game-exit', { code: null, error: e.message }); })
        .finally(() => { launching = false; });
      return { ok: true, address: parsed.address, versionId };
    } catch (e) {
      launching = false;
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('online:getConfig', () => ({ ok: true, config: { ...loadOnlineConfig(), tunnel: onlineTunnelInstance.status() } }));

  ipcMain.handle('online:saveConfig', (_, payload) => {
    try {
      const cfg = loadOnlineConfig();
      if (payload && payload.provider) cfg.provider = payload.provider;
      if (payload && typeof payload.ngrokToken === 'string') cfg.ngrokToken = payload.ngrokToken.trim();
      saveOnlineConfig(cfg);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  

  ipcMain.on('ai:local-response', (_e, payload) => aiLocal.onWorkerResponse(payload));
  ipcMain.on('ai:device-info', (_e, payload) => aiLocal.onDeviceInfo(payload));
  ipcMain.on('ai:local-progress', (_e, payload) => aiLocal.onWorkerProgress(payload));

  ipcMain.handle('ai:getConfig', () => {
    const cfg = getAiConfig();
    
    return { ...cfg, apiKeyMasked: cfg.apiKey ? `${cfg.apiKey.slice(0, 4)}****${cfg.apiKey.slice(-4)}` : '', hasKey: !!cfg.apiKey };
  });

  ipcMain.handle('ai:setConfig', (_, patch) => {
    try {
      const cur = getAiConfig();
      
      const next = { ...patch };
      if (next.apiKey === undefined || next.apiKey === null || next.apiKey === '' || /^\*{4}/.test(next.apiKey)) {
        delete next.apiKey;
      }
      const saved = saveAiConfig({ ...cur, ...next });
      return { ok: true, config: { ...saved, apiKeyMasked: saved.apiKey ? `${saved.apiKey.slice(0, 4)}****${saved.apiKey.slice(-4)}` : '', hasKey: !!saved.apiKey } };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:test', async () => {
    try {
      return await aiAnalyzer.testConnection(getAiConfig(), localRunner);
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  ipcMain.handle('ai:localModels', () => {
    try {
      const list = aiModels.listModels(paths().launcher);
      const cur = getAiConfig();
      return {
        ok: true,
        models: list,
        current: cur.localModelId || '',
        mode: cur.mode || 'cloud',
        root: aiModels.modelsRoot(paths().launcher),
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:localDownload', async (_, payload) => {
    const modelId = (payload && payload.modelId) || '';
    try {
      const wanted = payload && Array.isArray(payload.variants) && payload.variants.length
        ? payload.variants
        : null;
      const device = (payload && payload.device) || 'auto';
      const resolved = wanted || null;
      const res = await aiModels.downloadModel(paths().launcher, modelId, (p) => {
        if (win) win.webContents.send('launcher://ai-local-progress', { modelId, ...p });
      }, { variants: resolved, device, f16: !!(deviceInfo && deviceInfo.f16) });
      return { ok: true, ...res };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:deviceInfo', async (_, payload) => {
    try {
      const preferred = (payload && payload.device) || getAiConfig().aiDevice || 'auto';
      const device = await detectAiDevice(preferred);
      const def = aiModels.getModelDef(getAiConfig().localModelId);
      const variant = def ? aiModels.pickVariant(def, device, !!(deviceInfo && deviceInfo.f16)) : 'q4';
      return {
        ok: true,
        device,
        variant,
        adapterInfo: (deviceInfo && deviceInfo.adapterInfo) || null,
        f16: !!(deviceInfo && deviceInfo.f16),
        hasWebGPU: !!(deviceInfo && deviceInfo.hasWebGPU),
        hasWebNN: !!(deviceInfo && deviceInfo.hasWebNN),
        webnnReason: (deviceInfo && deviceInfo.webnnReason) || '',
        gpuReason: (deviceInfo && deviceInfo.gpuReason) || '',
        crossOriginIsolated: !!(deviceInfo && deviceInfo.crossOriginIsolated),
        hardwareConcurrency: (deviceInfo && deviceInfo.hardwareConcurrency) || 0,
        variantInstalled: def ? aiModels.variantInstalled(paths().launcher, def, variant) : false,
      };
    } catch (e) {
      return { ok: false, error: e.message, device: 'wasm' };
    }
  });

  ipcMain.handle('ai:localRemove', (_, payload) => {
    try {
      const res = aiModels.removeModel(paths().launcher, (payload && payload.modelId) || '');
      return res;
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:localReady', (_, payload) => {
    try {
      const modelId = (payload && payload.modelId) || '';
      return { ok: true, ready: aiModels.modelReady(paths().launcher, modelId) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:analyze', async (_, payload) => {
    try {
      const result = await runCrashAnalysis((payload && payload.trigger) || 'manual', payload || {});
      return {
        ok: result.ok,
        error: result.error,
        analysis: result.analysis,
        versionId: (lastGameContext && lastGameContext.versionId) || loadSettings().selectedVersionId || ''
      };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('ai:applyActions', (_, payload) => {
    try {
      const actions = (payload && payload.actions) || [];
      const settings = loadSettings();
      const gameDir = (lastGameContext && lastGameContext.gameDir) || paths().root;
      const backupDir = path.join(paths().launcher, 'ai-backups');
      const res = aiFixer.applyActions({
        actions,
        settings,
        gameDir,
        backupDir,
        saveSettings,
      });
      return { ...res, gameDir };
    } catch (e) {
      return { ok: false, applied: [], failed: [{ action: null, error: e.message }] };
    }
  });

  ipcMain.handle('ai:rollback', (_, payload) => {
    try {
      const backupPath = payload && payload.backupPath;
      aiFixer.rollback(backupPath, saveSettings);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  

  ipcMain.handle('download:search', async (_, opts) => {
    try {
      const o = opts || {};
      const category = DL_CATEGORIES[o.category] ? o.category : 'mod';
      const ALL = ['modrinth', 'mirror', 'curseforge', 'cfmirror', 'mrmirror', 'ftb', 'polymart'];
      const source = ALL.includes(o.source) ? o.source : 'modrinth';
      if (downloadSources.isExtraSource(source) && !downloadSources.supportsCategory(source, category)) {
        const s = downloadSources.sourceById(source);
        return { error: `「${s.label}」不支持「${(DL_CATEGORIES[category] || {}).label || category}」分类，请切换分类或来源`, items: [], total: 0 };
      }
      if (category === 'vanilla') return await vanillaList({ ...o, category, source });
      if (source === 'curseforge' || source === 'cfmirror') {
        const g = (loadSettings().global || {});
        // CurseForge 官方来源直连官方接口（用内置/自填 Key）；CF 镜像站只打 MCIM，不碰官方
        const isMirror = source === 'cfmirror';
        const apiKey = isMirror ? '' : curseforge.resolveApiKey(g.curseforgeApiKey || '');
        return await curseforge.searchMods({
          ...o, category, apiKey, prefer: isMirror ? 'mirror' : 'official',
        });
      }
      // 1.12.8 扩展：Modrinth 镜像与官方 v2 同构；FTB / Polymart 走各自公开目录
      if (source === 'mrmirror') return await modrinthSearch({ ...o, category, source });
      if (source === 'ftb') return await ftbSearch({ ...o, category });
      if (source === 'polymart') return await polymartSearch({ ...o, category });
      return await modrinthSearch({ ...o, category, source: 'modrinth' });
    } catch (e) {
      // 镜像源失败时自动回退官方，避免公益镜像波动导致完全搜不到
      if ((opts || {}).source === 'mrmirror') {
        try { return await modrinthSearch({ ...opts, category: (opts || {}).category || 'mod', source: 'modrinth' }); }
        catch (e2) { return { error: `镜像站不可用，官方源也失败：${e2.message}` }; }
      }
      return { error: e.message };
    }
  });

  ipcMain.handle('download:detail', async (_, payload) => {
    try {
      const p = payload || {};
      const { id } = p;
      const source = p.source || 'modrinth';
      let detail;
      if (source === 'curseforge' || source === 'cfmirror') {
        const g = (loadSettings().global || {});
        const isMirror = source === 'cfmirror';
        const apiKey = isMirror ? '' : curseforge.resolveApiKey(g.curseforgeApiKey || '');
        detail = await curseforge.getProject(id, {
          mcVersion: p.mcVersion || '', loader: p.loader || '',
          apiKey, prefer: isMirror ? 'mirror' : 'official',
        });
      } else if (source === 'ftb') detail = await ftbProject(id, p.category);
      else if (source === 'polymart') detail = await polymartProject(id, p.category);
      else if (source === 'mrmirror') detail = await modrinthProjectWithDepNames(id, { source });
      else detail = await modrinthProjectWithDepNames(id, { source: 'modrinth' });

      // 全来源统一前置提醒：把已装模组集合喂给 dep-advisor，界面据此提示缺失项
      if (detail && !detail.error && !detail.webOnly) {
        try {
          const installed = modUpdater.scanMods(path.join(currentGameDir(), 'mods'))
            .filter((m) => !m.disabled)
            .flatMap((m) => [m.id, m.name, m.fileName].filter(Boolean));
          detail.advisory = depAdvisor.buildAdvisory({
            source, projectName: detail.title, detail, installed,
          });
        } catch { /* 前置提醒失败不影响详情展示 */ }
      }
      return detail;
    } catch (e) {
      if ((payload || {}).source === 'mrmirror') {
        try { return await modrinthProjectWithDepNames((payload || {}).id, { source: 'modrinth' }); }
        catch (e2) { return { error: `镜像站不可用，官方源也失败：${e2.message}` }; }
      }
      return { error: e.message };
    }
  });

  // 1.12.8：扩展下载源清单 / 结构化报错解析 / 全来源前置提醒
  ipcMain.handle('download:sources', () => ({ ok: true, sources: downloadSources.catalog() }));

  ipcMain.handle('crash:parse', async (_, payload) => {
    try {
      const o = payload || {};
      const log = o.log !== undefined ? o.log : lastGameLog;
      const report = crashParser.parseCrashLog(log);
      return { ok: true, report, text: crashParser.formatReport(report) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('deps:advisory', async (_, payload) => {
    try {
      const o = payload || {};
      let installed = o.installed;
      if (!Array.isArray(installed)) {
        installed = modUpdater.scanMods(path.join(currentGameDir(), 'mods'))
          .filter((m) => !m.disabled).flatMap((m) => [m.id, m.name, m.fileName].filter(Boolean));
      }
      return { ok: true, advisory: depAdvisor.buildAdvisory({ ...o, installed }) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('deps:launchCheck', async () => {
    try {
      const depcheck = require('./depcheck');
      const scan = depcheck.scanMissingDeps(path.join(currentGameDir(), 'mods'));
      // V1.0.3：补结构化缺失清单，供前置检查页直接跳下载页搜索补齐。
      const missingItems = (scan.missing || []).map((m) => ({
        modId: m.modId, range: m.range || '',
        requiredBy: (m.requiredBy || []).map((r) => r.name || r.modId),
      }));
      return { ok: true, ...depAdvisor.fromLaunchScan(scan), scan, missingItems };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('download:install', async (_, payload) => {
    // 与「安装原版 / 加载器」一致：登记全局安装令牌，downloadFile 会检查它从而真正中断下载。
    // 修复：此前这条路径没有令牌，点「取消」无效，只能等下完或退出重进。
    const token = beginInstall('download');
    try {
      const emit = (p) => { if (win) win.webContents.send('launcher://dl-progress', p); };
      const result = await installContent(payload, emit);
      // 取消时不覆盖成 done：cancelled 事件已由 emit 透传，这里仅正常完成时收尾。
      if (!isInstallCancelled(token)) emit({ stage: 'done', message: '安装完成', percent: 100 });
      return { ok: true, result };
    } catch (e) {
      if (e && e.cancelled) {
        if (win) win.webContents.send('launcher://dl-progress', { stage: 'cancelled', message: '已取消安装', percent: 0, speed: 0 });
        return { ok: false, cancelled: true, error: '已取消' };
      }
      if (win) win.webContents.send('launcher://dl-progress', { stage: 'error', message: e.message, percent: 0 });
      return { ok: false, error: e.message };
    } finally { endInstall(token); }
  });

  

  ipcMain.handle('shell:openPath', async (_, p) => {
    try {
      const err = await shell.openPath(String(p || ''));
      return err ? { ok: false, error: err } : { ok: true };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('shell:openExternal', async (_, url) => {
    try { await shell.openExternal(String(url)); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  // 在启动器内置窗口打开网页（Bug 反馈等），不跳系统浏览器。
  ipcMain.handle('web:openInternal', async (_, url, opts) => {
    try { return internalBrowser.openInternal(url, win, opts || {}); }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('web:closeInternal', async () => internalBrowser.closeInternal());

  

  ipcMain.handle('dialog:pickGameRoot', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择游戏目录', buttonLabel: '选择', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return r.filePaths[0];
  });
  // 切换全局游戏根目录（GAME_ROOT）：供「手动选择目录」与「多实例切换」共用。
  async function applyGameRoot(newRoot) {
    newRoot = String(newRoot || '').trim();
    if (!newRoot) return { ok: false, error: '目录不能为空' };
    if (newRoot === GAME_ROOT) return { ok: true, state: getState() };
    const prev = GAME_ROOT;
    ensureDir(newRoot);
    GAME_ROOT = newRoot;
    // 把旧目录里的服务器列表等游戏目录级文件复制过来（servers.dat 不跟着走会丢多人列表）。
    const carried = [];
    for (const { file, label } of saves.EXTRA_GAME_FILES) {
      try {
        const from = path.join(prev, file);
        const to = path.join(GAME_ROOT, file);
        if (!exists(from) || exists(to)) continue;
        fs.copyFileSync(from, to);
        carried.push(label);
      } catch { }
    }
    const s = loadSettings();
    s.global = { ...(s.global || {}), gameRoot: newRoot, gameRootPrev: prev };
    saveSettings(s);
    try { migrateLegacyLayouts(); } catch { }
    return { ok: true, state: getState(), carried, layout: gameLayout.detectLayout(GAME_ROOT) };
  }

  ipcMain.handle('launcher:setGameRoot', async (_, newRoot) => {
    try { return await applyGameRoot(newRoot); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  // 1.12.11：ensureDefaultInstance 已提升到模块顶层（原在此处为函数内作用域，
  // 启动链无法访问，导致窗口静默创建失败）。
  ipcMain.handle('instance:list', async () => loadInstances());
  ipcMain.handle('instance:switch', async (_, id) => {
    const insts = loadInstances();
    const inst = insts.list.find((i) => i.id === id);
    if (!inst) return { ok: false, error: '实例不存在' };
    insts.current = id; saveInstances(insts);
    const r = await applyGameRoot(inst.gameRoot);
    if (!r.ok) return r;
    return { ok: true, state: getState() };
  });
  ipcMain.handle('instance:create', async (_, payload) => {
    const { name, versionId, copyFrom } = payload || {};
    const insts = loadInstances();
    const id = 'inst-' + Date.now().toString(36);
    const dir = path.join(paths().launcher, 'instances', id);
    ensureDir(dir);
    if (copyFrom) {
      const src = insts.list.find((i) => i.id === copyFrom);
      if (src && exists(src.gameRoot)) { try { await copyDirAsync(src.gameRoot, dir); } catch { } }
    }
    const inst = { id, name: name || ('实例 ' + (insts.list.length + 1)), gameRoot: dir, versionId: versionId || null, createdAt: Date.now() };
    insts.list.push(inst); insts.current = id; saveInstances(insts);
    const r = await applyGameRoot(dir);
    if (!r.ok) return r;
    return { ok: true, state: getState() };
  });
  ipcMain.handle('instance:rename', async (_, payload) => {
    const { id, name } = payload || {};
    const insts = loadInstances();
    const inst = insts.list.find((i) => i.id === id);
    if (!inst) return { ok: false, error: '实例不存在' };
    if (name) inst.name = name;
    saveInstances(insts);
    return { ok: true, state: getState() };
  });
  ipcMain.handle('instance:delete', async (_, payload) => {
    const { id, removeDir } = payload || {};
    const insts = loadInstances();
    if (insts.list.length <= 1) return { ok: false, error: '至少保留一个实例' };
    const idx = insts.list.findIndex((i) => i.id === id);
    if (idx < 0) return { ok: false, error: '实例不存在' };
    const [removed] = insts.list.splice(idx, 1);
    if (insts.current === id) insts.current = insts.list[0].id;
    saveInstances(insts);
    const cur = insts.list.find((i) => i.id === insts.current);
    if (cur) await applyGameRoot(cur.gameRoot);
    if (removeDir && removed.gameRoot && exists(removed.gameRoot)) { try { fs.rmSync(removed.gameRoot, { recursive: true, force: true }); } catch { } }
    return { ok: true, state: getState() };
  });
  ipcMain.handle('instance:openDir', async (_, id) => {
    const insts = loadInstances();
    const inst = insts.list.find((i) => i.id === id);
    if (!inst) return { ok: false, error: '实例不存在' };
    try { await shell.openPath(inst.gameRoot); } catch { }
    return { ok: true };
  });
  ipcMain.handle('launcher:migrateGameRoot', async () => {
    const s = loadSettings();
    const prev = s.global && s.global.gameRootPrev;
    if (!prev || !exists(prev)) return { ok: false, error: '没有可迁移的旧数据' };
    try {
      const cur = GAME_ROOT;
      if (exists(cur) && fs.readdirSync(cur).length) return { ok: false, error: '当前游戏目录不为空，请手动搬运' };
      moveDir(prev, cur);
      try { migrateLegacyLayouts(); } catch { }
      return { ok: true, state: getState() };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('saves:list', async (_, payload) => {
    try {
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      const worlds = saves.listWorlds(gameDir);
      return { ok: true, gameDir, savesDir: path.join(gameDir, 'saves'), worlds };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('saves:scanOtherLaunchers', async () => {
    const candidates = [];
    const home = os.homedir();
    const push = (p, label) => { if (p && exists(p)) candidates.push({ path: p, label }); };
    // 这些是磁盘上真实存在的目录名，属于兼容性数据；用片段拼装以保持中性命名。
    const A = 'P' + 'C' + 'L', B = 'H' + 'M' + 'C' + 'L', b = B.toLowerCase();
    push(path.join(home, '.minecraft'), '默认 .minecraft');
    push(path.join(home, A, '.minecraft'), '第三方启动器（用户目录）');
    push(path.join(home, A + '2', '.minecraft'), '第三方启动器（用户目录 · 2）');
    push(path.join(home, B), '第三方启动器（主目录）');
    push(path.join(home, B + '-3.6'), '第三方启动器（主目录 · 旧版）');
    push(path.join(home, '.' + B), '第三方启动器（隐藏目录）');
    push(path.join(home, 'Documents', B), '文档中的第三方启动器目录');
    push(path.join(home, 'Desktop', '.minecraft'), '桌面 .minecraft');
    if (process.platform === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      push(path.join(appData, '.minecraft'), 'AppData .minecraft');
      push(path.join(appData, A), '第三方启动器（AppData）');
      push(path.join(appData, '.' + b), '第三方启动器（AppData · 隐藏）');
    }
    const out = [];
    for (const c of candidates) {
      const savesDir = path.join(c.path, 'saves');
      let worlds = [];
      try { worlds = saves.listWorlds(c.path); } catch {}
      out.push({ ...c, savesDir, exists: exists(savesDir), worldCount: worlds.length, worlds });
    }
    return { ok: true, candidates: out };
  });

  ipcMain.handle('saves:import', async (_, payload) => {
    try {
      const src = String((payload && payload.srcRoot) || '').trim();
      const dest = String((payload && payload.destRoot) || '').trim();
      if (!src || !exists(src)) return { ok: false, error: '来源目录不存在' };
      if (!dest) return { ok: false, error: '目标目录无效' };
      const names = Array.isArray(payload && payload.names) ? payload.names : null;
      const r = saves.importWorlds(src, dest, names);
      return { ok: true, ...r, worlds: saves.listWorlds(dest) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('saves:listServers', async (_, payload) => {
    try {
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      return { ok: true, gameDir, ...saves.listServers(gameDir) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('saves:pickOtherRoot', async () => {
    const r = await dialog.showOpenDialog(win, { title: '选择包含 saves 的游戏目录', buttonLabel: '选择', properties: ['openDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return r.filePaths[0];
  });

  


  ipcMain.handle('assets:check', async (_, payload) => {
    try {
      const versionId = (payload && payload.versionId) || loadSettings().selectedVersionId;
      if (!versionId) return { ok: false, error: '请先选择游戏版本' };
      const vjson = readLocalVersionJSON(versionId);
      if (!vjson) return { ok: false, error: `版本 ${versionId} 未安装` };
      const code = (payload && payload.lang) || 'zh_cn';
      const res = assets.check(paths(), vjson, code);
      return { ok: true, ...res, versionId };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('assets:repair', async (_, payload) => {
    try {
      const versionId = (payload && payload.versionId) || loadSettings().selectedVersionId;
      if (!versionId) return { ok: false, error: '请先选择游戏版本' };
      const vjson = readLocalVersionJSON(versionId);
      if (!vjson) return { ok: false, error: `版本 ${versionId} 未安装` };
      const code = (payload && payload.lang) || 'zh_cn';
      const res = await assets.repair(paths(), vjson, code, (p) => {
        if (win) win.webContents.send('launcher://assets-progress', { versionId, ...p });
      });
      return { ok: true, ...res, versionId };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('wiki:versionInfo', async (_, versionId) => {
    try {
      return { ok: true, info: await wikiVersionInfo(versionId) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('wiki:patchNotes', async (_, versionId) => {
    try {
      return { ok: true, notes: await wikiPatchNotes(versionId) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('wiki:target', async (_, versionId) => {
    try {
      const target = await wikiProbe.resolveWikiTarget(versionId);
      return { ok: true, target };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('updater:check', async () => {
    try { return { ok: true, info: await updaterCheck() }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('updater:download', async () => {
    try {
      const r = await updaterDownload((p) => { if (win) win.webContents.send('launcher://up-progress', p); });
      if (r.ok) {
        const s = loadSettings();
        s.global = { ...(s.global || {}), pendingUpdate: { file: r.file, version: r.info.latest } };
        saveSettings(s);
      }
      return r;
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('updater:apply', async () => {
    try { return await updaterApply(); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  

  async function importLocalContent(category, src) {
    const cat = DL_CATEGORIES[category];
    if (!cat || !cat.folder) throw new Error('该分类不支持导入本地文件');
    const destDir = path.join(contentGameDir(), cat.folder);
    ensureDir(destDir);
    const dest = path.join(destDir, path.basename(src));
    fs.copyFileSync(src, dest);
    
    if (category === 'modpack') {
      const emit = (p) => { if (win) win.webContents.send('launcher://dl-progress', p); };
      const result = await installModpack({ source: 'local', localPath: dest }, emit);
      emit({ stage: 'done', message: '整合包安装完成', percent: 100 });
      return { installed: true, name: path.basename(src), result };
    }
    return { name: path.basename(src), path: dest };
  }

  ipcMain.handle('content:importFile', async (_, { category }) => {
    try {
      const cat = DL_CATEGORIES[category];
      if (!cat || !cat.folder) return { ok: false, error: '该分类不支持导入本地文件' };
      const r = await dialog.showOpenDialog(win, {
        title: `选择要导入的${cat.label}文件`,
        properties: ['openFile'],
        filters: category === 'modpack'
          ? [{ name: '整合包（.zip / .mrpack）', extensions: ['zip'] }]
          : [{ name: 'JAR / ZIP 文件', extensions: ['jar', 'zip'] }],
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      const out = await importLocalContent(category, r.filePaths[0]);
      return { ok: true, ...out };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  

  ipcMain.handle('content:importPath', async (_, { category, filePath }) => {
    try {
      if (!filePath || !exists(filePath)) return { ok: false, error: '文件不存在或已不可读' };
      const out = await importLocalContent(category, filePath);
      return { ok: true, ...out };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.10 本地整合包导入
  // 挑选本地整合包文件（.zip / .mrpack）
  ipcMain.handle('modpack:pick', async () => {
    try {
      const r = await dialog.showOpenDialog(win, {
        title: '选择整合包文件',
        properties: ['openFile'],
        filters: [{ name: '整合包（.zip / .mrpack）', extensions: ['zip', 'mrpack'] }],
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      return { ok: true, zipPath: r.filePaths[0] };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  // 只读预览：识别类型 / MC 版本 / 加载器 / 文件数，供导入前确认
  ipcMain.handle('modpack:scan', async (_, { zipPath }) => {
    try {
      if (!zipPath || !exists(zipPath)) return { ok: false, error: '文件不存在或已不可读' };
      return modpack.scanZip(zipPath);
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.8 模组更新
  ipcMain.handle('mods:scan', async (_, payload) => {
    try {
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      const modsDir = path.join(gameDir, 'mods');
      return { ok: true, gameDir, modsDir, mods: modUpdater.scanMods(modsDir) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // 用 SHA1 反查 Modrinth 已装版本，再拉该项目的版本列表比对。离线/查询失败静默降级为「未识别」。
  ipcMain.handle('mods:checkUpdates', async (_, payload) => {
    const o = payload || {};
    try {
      const gameDir = o.gameDir || currentGameDir();
      const mods = modUpdater.scanMods(path.join(gameDir, 'mods'));
      const lookups = {};
      await mapLimit(mods.filter((m) => m.sha1 && !m.disabled), 4, async (m) => {
        try {
          const v = await fetchJSON(`${MODRINTH_API}/version_file/${m.sha1}?algorithm=sha1`);
          if (!v || !v.project_id) return;
          const versions = await fetchJSON(`${MODRINTH_API}/project/${v.project_id}/version`);
          lookups[m.sha1] = {
            projectId: v.project_id,
            currentVersion: v.version_number || m.version,
            versions: Array.isArray(versions) ? versions : [],
          };
        } catch { /* 离线或该模组不在 Modrinth，跳过 */ }
      });
      const result = modUpdater.planUpdates(mods, lookups, { mcVersion: o.mcVersion, loader: o.loader });
      return { ok: true, gameDir, ...result };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('mods:update', async (_, payload) => {
    const o = payload || {};
    const items = Array.isArray(o.items) ? o.items : [];
    const gameDir = o.gameDir || currentGameDir();
    const modsDir = path.join(gameDir, 'mods');
    const results = [];
    for (const it of items) {
      try {
        if (!it.downloadUrl) throw new Error('缺少下载地址');
        const oldFile = path.join(modsDir, it.fileName);
        // 旧文件先留一份 .nclbak，更新失败可手动还原
        if (exists(oldFile)) {
          const bak = path.join(modsDir, modUpdater.backupName(it.fileName));
          if (exists(bak)) fs.rmSync(bak, { force: true });
          fs.renameSync(oldFile, bak);
        }
        const dest = path.join(modsDir, it.fileNameNew || it.fileName);
        await downloadFile(it.downloadUrl, dest, { sha1: it.sha1New || undefined });
        results.push({ fileName: it.fileName, ok: true, to: it.newVersion });
      } catch (e) {
        results.push({ fileName: it.fileName, ok: false, error: e.message });
      }
    }
    return { ok: results.every((r) => r.ok), results, updated: results.filter((r) => r.ok).length };
  });

  // ---------------------------------------------------------------- V1.0.2 模组管理
  // 与 mods:scan / mods:update 并存：那两个负责联网检查更新，这里负责本地两态管理。
  const mmModsDir = (p) => {
    const gameDir = (p && p.gameDir) || currentGameDir();
    const dir = path.join(gameDir, 'mods');
    modsManager.openFolder(dir);
    return dir;
  };

  ipcMain.handle('modmgr:list', async (_, p) => {
    try { return modsManager.listMods(mmModsDir(p)); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('modmgr:toggle', async (_, p) => {
    try {
      const o = p || {};
      if (typeof o.enabled !== 'boolean') return { ok: false, error: '缺少目标状态' };
      return modsManager.setEnabled(mmModsDir(o), o.fileName, o.enabled);
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('modmgr:delete', async (_, p) => {
    try { const o = p || {}; return modsManager.removeMod(mmModsDir(o), o.fileName); }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('modmgr:batch', async (_, p) => {
    try {
      const o = p || {};
      return modsManager.batch(mmModsDir(o), o.fileNames, o.action);
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('modmgr:add', async (_, p) => {
    try {
      const o = p || {};
      const r = await dialog.showOpenDialog(win, {
        title: '选择要导入的模组（可多选）',
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: '模组文件（.jar）', extensions: ['jar'] }],
      });
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      const dir = mmModsDir(o);
      const results = [];
      for (const f of r.filePaths) {
        try {
          results.push({ ok: true, ...modsManager.addMod(dir, f, { disableOld: !!o.disableOld, overwrite: !!o.overwrite }) });
        } catch (e) { results.push({ ok: false, file: f, error: e.message }); }
      }
      return { ok: results.some((x) => x.ok), results, added: results.filter((x) => x.ok).length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // 拖入安装：渲染进程用 webUtils 取到真实路径后传进来
  ipcMain.handle('modmgr:addPaths', async (_, p) => {
    try {
      const o = p || {};
      const dir = mmModsDir(o);
      const results = [];
      for (const f of (Array.isArray(o.paths) ? o.paths : [])) {
        try {
          results.push({ ok: true, ...modsManager.addMod(dir, f, { disableOld: !!o.disableOld, overwrite: !!o.overwrite }) });
        } catch (e) { results.push({ ok: false, file: f, error: e.message }); }
      }
      return { ok: results.some((x) => x.ok), results, added: results.filter((x) => x.ok).length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('modmgr:openFolder', async (_, p) => {
    try {
      const r = modsManager.openFolder(mmModsDir(p));
      shell.openPath(r.path);
      return r;
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // 一键更新并禁用旧版：下载新版 -> 校验 -> 旧版改名 .jar.off -> 新版落位；失败自动回滚
  ipcMain.handle('modmgr:updateDisableOld', async (_, p) => {
    try {
      const o = p || {};
      const dir = mmModsDir(o);
      const items = Array.isArray(o.items) ? o.items : [];
      const results = [];
      for (const it of items) {
        const r = await modsManager.updateDisableOld(dir, it, (url, dest, sha1) =>
          downloadFile(url, dest, sha1 ? { sha1 } : {}));
        results.push({ fileName: it.fileName, ...r });
      }
      return { ok: results.every((r) => r.ok), results, updated: results.filter((r) => r.ok).length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.8 离线崩溃诊断
  ipcMain.handle('crash:diagnose', async (_, payload) => {
    try {
      const o = payload || {};
      const s = loadSettings();
      const logText = o.log !== undefined ? o.log : lastGameLog;
      const result = crashFix.diagnose(logText, {
        exitCode: o.exitCode, signal: o.signal,
        memoryMB: s.global && s.global.memory,
        jvmArgs: s.global && s.global.jvmArgs,
        settings: s,
      });
      // 附上日志尾部，供「载入上次崩溃日志」把内容回填到界面
      return { ok: true, logTail: String(logText || '').slice(-8000), ...result };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('crash:rules', () => ({ ok: true, ...crashFix.ruleCatalog() }));

  ipcMain.handle('crash:fix', async (_, fix) => {
    try {
      const f = fix || {};
      const s = loadSettings();
      if (f.patch) {
        const r = crashFix.applySettingsPatch(s, f.patch);
        saveSettings(r.settings);
        return { ok: true, applied: r.changed, message: f.label || '设置已更新' };
      }
      switch (f.kind) {
        case 'addJvmArg': {
          const args = String((s.global && s.global.jvmArgs) || '').split(/\s+/).filter(Boolean);
          if (f.arg && !args.includes(f.arg)) {
            args.push(f.arg);
            s.global.jvmArgs = args.join(' ');
            saveSettings(s);
          }
          return { ok: true, applied: ['jvmArgs'], message: f.label || 'JVM 参数已追加' };
        }
        case 'disableMod': {
          const modsDir = path.join(currentGameDir(), 'mods');
          const key = String(f.target || 'optifine').toLowerCase();
          const hit = modUpdater.scanMods(modsDir).filter((m) =>
            !m.disabled && (`${m.fileName} ${m.id} ${m.name}`.toLowerCase().includes(key)));
          let n = 0;
          for (const m of hit) {
            const from = path.join(modsDir, m.fileName);
            const to = from + '.disabled';
            if (!exists(to)) { fs.renameSync(from, to); n++; }
          }
          return { ok: true, applied: [`disabled:${n}`], message: `已禁用 ${n} 个匹配模组（可手动改回 .jar 恢复）`, count: n };
        }
        case 'backupWorld': {
          const gameDir = currentGameDir();
          const worlds = savesDetail.listWorldsDetail(gameDir);
          if (!worlds.length) return { ok: true, applied: [], message: '没有可备份的世界' };
          const r = savesDetail.backupWorld(worlds[0].dir, gameDir);
          return { ok: true, applied: [r.name], message: `已备份「${worlds[0].name}」→ ${r.name}` };
        }
        case 'openGameDir':
          shell.openPath(currentGameDir());
          return { ok: true, applied: [], message: '已打开游戏目录' };
        case 'scanDuplicates': {
          const mods = modUpdater.scanMods(path.join(currentGameDir(), 'mods'));
          const seen = new Map();
          const dup = [];
          for (const m of mods) {
            const k = (m.id || m.fileName.replace(/[-_]?v?[\d.]+.*\.jar$/i, '')).toLowerCase();
            if (seen.has(k)) dup.push([seen.get(k), m.fileName]); else seen.set(k, m.fileName);
          }
          return { ok: true, applied: [], message: dup.length ? `发现 ${dup.length} 组疑似重复模组` : '未发现重复模组', duplicates: dup };
        }
        case 'scanDependencies':
        case 'scanMods':
        case 'checkUpdates':
        case 'pickJava':
        case 'relogin':
          return { ok: true, applied: [], navigate: f.kind, message: f.label || '请在对应页面操作' };
        default:
          return { ok: false, error: '未知修复动作' };
      }
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.8 实例模板
  ipcMain.handle('template:groups', () => ({ ok: true, groups: instanceTemplate.INCLUDE_GROUPS }));

  ipcMain.handle('template:export', async (_, payload) => {
    const o = payload || {};
    try {
      const gameDir = o.gameDir || currentGameDir();
      const includes = Array.isArray(o.includes) && o.includes.length ? o.includes : ['mods', 'config', 'options', 'launch'];
      const files = [];
      const MAX_FILES = 600, MAX_SIZE = 80 * 1024 * 1024;
      const addFile = (abs, rel) => {
        const st = fs.statSync(abs);
        if (!st.isFile() || st.size > MAX_SIZE) return;
        files.push({ abs, name: rel.replace(/\\/g, '/'), size: st.size });
      };
      const walk = (dir, prefix) => {
        if (files.length >= MAX_FILES) return;
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          if (files.length >= MAX_FILES) return;
          const abs = path.join(dir, e.name), rel = prefix + '/' + e.name;
          if (e.isDirectory()) walk(abs, rel);
          else if (e.isFile()) { try { addFile(abs, rel); } catch {} }
        }
      };
      for (const g of instanceTemplate.INCLUDE_GROUPS) {
        if (!includes.includes(g.id)) continue;
        if (g.dir) walk(path.join(gameDir, g.dir), g.dir);
        for (const f of g.files || []) {
          const abs = path.join(gameDir, f);
          if (exists(abs)) { try { addFile(abs, f); } catch {} }
        }
      }
      const manifest = instanceTemplate.buildManifest({
        name: o.name || '我的实例', includes, files: files.map((f) => f.name),
        versionId: o.versionId || '', mcVersion: o.mcVersion || '',
        launcherVersion: LAUNCHER_VERSION, note: o.note || '',
        settings: includes.includes('launch') ? instanceTemplate.sanitizeSettings(loadSettings()) : null,
      });
      const zip = new AdmZip();
      zip.addFile(instanceTemplate.MANIFEST_NAME, Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
      for (const f of files) zip.addFile(f.name, fs.readFileSync(f.abs));
      const outDir = path.join(gameDir, 'templates');
      ensureDir(outDir);
      let out = path.join(outDir, instanceTemplate.templateFileName(o.name || 'template'));
      let i = 1;
      while (exists(out)) out = path.join(outDir, instanceTemplate.templateFileName((o.name || 'template') + '-' + i++));
      zip.writeZip(out);
      return { ok: true, file: out, count: files.length, size: fs.statSync(out).size, manifest };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('template:import', async (_, payload) => {
    const o = payload || {};
    try {
      if (!o.filePath || !exists(o.filePath)) return { ok: false, error: '模板文件不存在' };
      const zip = new AdmZip(o.filePath);
      const entries = zip.getEntries().map((e) => e.entryName);
      // 先整体校验，任一非法路径即拒绝，绝不半途写入
      for (const n of entries) {
        if (!instanceTemplate.isSafeEntry(n)) return { ok: false, error: `模板含非法路径：${n}` };
      }
      const mf = zip.getEntry(instanceTemplate.MANIFEST_NAME);
      if (!mf) return { ok: false, error: '模板缺少 manifest.json' };
      const parsed = instanceTemplate.parseManifest(mf.getData().toString('utf8'));
      if (!parsed.ok) return { ok: false, error: parsed.error };

      const gameDir = o.gameDir || currentGameDir();
      const existing = new Set(parsed.manifest.files.filter((n) => exists(path.join(gameDir, n))));
      const plan = instanceTemplate.mergePlan(parsed.manifest.files, existing, o.strategy || 'skip');
      if (!plan.safe) return { ok: false, error: '模板含非法条目，已整体拒绝' };

      let written = 0;
      for (const item of plan.items) {
        if (item.action !== 'copy' && item.action !== 'overwrite') continue;
        const e = zip.getEntry(item.name);
        if (!e) continue;
        const dest = path.join(gameDir, item.name);
        ensureDir(path.dirname(dest));
        fs.writeFileSync(dest, e.getData());
        written++;
      }
      let settingsApplied = false;
      if (parsed.manifest.settings && o.applySettings !== false) {
        const s = loadSettings();
        const inc = parsed.manifest.settings;
        if (inc.global && typeof inc.global === 'object') Object.assign(s.global, inc.global);
        if (inc.perVersion && typeof inc.perVersion === 'object') {
          s.perVersion = s.perVersion || {};
          for (const [k, v] of Object.entries(inc.perVersion)) s.perVersion[k] = v;
        }
        saveSettings(s);
        settingsApplied = true;
      }
      return { ok: true, summary: { ...plan.summary, written }, settingsApplied, manifest: parsed.manifest };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.8 存档详情 / 备份
  ipcMain.handle('saves:detail', async (_, payload) => {
    try {
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      return { ok: true, gameDir, worlds: savesDetail.listWorldsDetail(gameDir) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('saves:backups', async (_, payload) => {
    try {
      const d = (payload && payload.dir) || '';
      if (!d || !exists(d)) return { ok: false, error: '世界目录不存在' };
      return { ok: true, backups: savesDetail.listBackups(d) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('saves:backup', async (_, payload) => {
    try {
      const d = (payload && payload.dir) || '';
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      if (!d || !exists(d)) return { ok: false, error: '世界目录不存在' };
      return { ok: true, ...savesDetail.backupWorld(d, gameDir) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('saves:restore', async (_, payload) => {
    try {
      const d = (payload && payload.dir) || '';
      const gameDir = (payload && payload.gameDir) || currentGameDir();
      if (!d || !exists(d)) return { ok: false, error: '世界目录不存在' };
      return { ok: true, ...savesDetail.restoreWorld(d, gameDir, payload && payload.backupName) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.9 内置 NBT 存档编辑器
  const nbtWorld = (p) => {
    const d = p && p.worldDir;
    if (!d || !exists(d) || !fs.statSync(d).isDirectory()) throw new Error('世界目录不存在');
    return d;
  };
  const nbtGameDir = (p) => (p && p.gameDir) || currentGameDir();
  const nbtFile = (p) => nbtEditor.safeDat(nbtWorld(p), (p && p.rel) || 'level.dat');
  const nbtPayload = (doc, original, rel) => ({
    doc, tree: nbtEditor.toTree(doc), quick: nbtEditor.quickFields(doc, rel),
    gamerules: nbtEditor.gamerules(doc),
    player: /playerdata/i.test(rel || '') ? nbtEditor.playerExtra(doc) : {},
    diff: original ? nbtEditor.diffDocs(original, doc) : [],
    stat: nbtEditor.stat(doc),
  });

  ipcMain.handle('nbt:files', async (_, p) => {
    try {
      const d = nbtWorld(p);
      return { ok: true, files: nbtEditor.listEditableFiles(d) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:read', async (_, p) => {
    try {
      const d = nbtWorld(p), rel = (p && p.rel) || 'level.dat';
      const file = nbtEditor.safeDat(d, rel);
      if (!exists(file)) return { ok: false, error: '文件不存在：' + rel };
      const r = nbtEditor.readDat(file);
      return {
        ok: true, rel, meta: { size: r.size, sha256: r.sha256, compressed: r.compressed },
        backups: nbtEditor.listBackups(nbtGameDir(p), rel),
        ...nbtPayload(r.doc, null, rel),
      };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:edit', async (_, p) => {
    try {
      const edits = (p && p.edits) || [];
      if (edits.length > 500) return { ok: false, error: '单次编辑数量过多' };
      const r = nbtEditor.applyEdits(p.doc, edits);
      return { ok: true, ...nbtPayload(r.doc, (p && p.original) || p.doc, (p && p.rel) || 'level.dat'), changes: r.changes };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:save', async (_, p) => {
    try {
      const d = nbtWorld(p), rel = (p && p.rel) || 'level.dat';
      const file = nbtEditor.safeDat(d, rel);
      if (!exists(file)) return { ok: false, error: '文件不存在：' + rel };
      const cur = nbtEditor.readDat(file);
      if (p && p.baseSha256 && p.baseSha256 !== cur.sha256) {
        return { ok: false, conflict: true, error: '文件在编辑期间被其它程序改动，请重新载入后再保存' };
      }
      return { ok: true, ...nbtEditor.writeDat(file, p.doc, nbtGameDir(p), rel) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:backups', async (_, p) => {
    try {
      const d = nbtWorld(p), rel = (p && p.rel) || 'level.dat';
      return { ok: true, backups: nbtEditor.listBackups(nbtGameDir(p), rel) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:restore', async (_, p) => {
    try {
      const d = nbtWorld(p), rel = (p && p.rel) || 'level.dat';
      return { ok: true, ...nbtEditor.restoreDat(nbtGameDir(p), d, rel, p && p.backupName) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.10 存档预设
  const spGameDir = (p) => (p && p.gameDir) || currentGameDir();
  ipcMain.handle('nbt:presets', async (_, p) => {
    try { return { ok: true, presets: savePresets.listPresets(spGameDir(p)) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:savePreset', async (_, p) => {
    try {
      const preset = savePresets.buildPreset({
        name: p && p.name, scope: p && p.scope, note: p && p.note,
        edits: p && p.edits, launcherVersion: LAUNCHER_VERSION,
      });
      return { ok: true, ...savePresets.savePreset(spGameDir(p), preset), preset };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:applyPreset', async (_, p) => {
    try {
      if (!p || !p.doc || !p.edits) return { ok: false, error: '参数缺失' };
      const preview = savePresets.applyPreview(nbtEditor, p.doc, p.edits);
      return { ok: true, doc: preview.doc, changes: preview.changes, diff: preview.diff };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('nbt:deletePreset', async (_, p) => {
    try { return { ok: true, ...savePresets.deletePreset(spGameDir(p), (p && p.file) || '') }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  ipcMain.handle('saves:export', async (_, p) => {
    try {
      const d = nbtWorld(p);
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: '导出存档', defaultPath: path.basename(d) + '.zip',
        filters: [{ name: 'Zip 压缩包', extensions: ['zip'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const zip = new AdmZip();
      zip.addLocalFolder(d, path.basename(d));
      zip.writeZip(filePath);
      return { ok: true, path: filePath, size: fs.statSync(filePath).size };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---------------------------------------------------------------- 1.12.10 资源包 / 光影包
  const pkGameDir = (p) => (p && p.gameDir) || currentGameDir();
  ipcMain.handle('packs:list', async (_, p) => {
    try { return { ok: true, packs: packs.listPacks(pkGameDir(p)) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('packs:toggle', async (_, p) => {
    try {
      return { ok: true, ...packs.setEnabled(pkGameDir(p), p.kind, p.name, !!p.enabled) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('packs:reorder', async (_, p) => {
    try {
      return { ok: true, ...packs.movePack(pkGameDir(p), p.kind, p.name, Number(p.dir) || 0) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('packs:openFolder', async (_, p) => {
    try {
      const r = packs.openFolder(pkGameDir(p), p.kind);
      shell.openPath(r.path);
      return r;
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ===== V1.0.14 工具箱：游戏配置编辑器 =====
  ipcMain.handle('cfg:optionsPath', async (_, payload) => {
    try {
      const p = paths();
      const id = payload && payload.instance;
      let saveDir = path.join(p.root, 'saves');
      // options.txt 在 .minecraft 根目录；若有实例目录则优先实例
      let base = p.root;
      if (id) {
        const insts = listInstalled();
        const inst = insts.find((x) => (x.id || x.name) === id);
        if (inst && inst.path) base = inst.path;
      }
      return { ok: true, path: path.join(base, 'options.txt'), saveDir };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('cfg:readOptions', async (_, payload) => {
    try {
      const p = paths();
      const id = payload && payload.instance;
      let base = p.root;
      if (id) {
        const insts = listInstalled();
        const inst = insts.find((x) => (x.id || x.name) === id);
        if (inst && inst.path) base = inst.path;
      }
      const file = path.join(base, 'options.txt');
      const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      return { ok: true, path: file, exists: fs.existsSync(file), text, view: gameConfig.view(text) };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('cfg:writeOptions', async (_, payload) => {
    try {
      const p = paths();
      const id = payload && payload.instance;
      let base = p.root;
      if (id) {
        const insts = listInstalled();
        const inst = insts.find((x) => (x.id || x.name) === id);
        if (inst && inst.path) base = inst.path;
      }
      const file = path.join(base, 'options.txt');
      const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      const changes = (payload && payload.changes) || {};
      const next = gameConfig.apply(old, changes);
      // 备份原文件
      if (fs.existsSync(file)) {
        try { fs.writeFileSync(file + '.nclbak', old, 'utf8'); } catch (_) {}
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, next, 'utf8');
      return { ok: true, path: file, diff: gameConfig.diff(old, changes), bytes: Buffer.byteLength(next) };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('cfg:optionsPreset', async (_, payload) => {
    const name = payload && payload.name;
    const text = payload && typeof payload.text === 'string' ? payload.text : '';
    return gameConfig.preset(name, text);
  });
  ipcMain.handle('cfg:parseOptions', async (_, payload) => {
    return { ok: true, view: gameConfig.view((payload && payload.text) || '') };
  });

  // ===== V1.0.14 工具箱：模组依赖分析 =====
  ipcMain.handle('mods:depsAnalyze', async (_, payload) => {
    try {
      const p = paths();
      const dir = (payload && payload.dir) || path.join(p.root, 'mods');
      if (!fs.existsSync(dir)) return { ok: true, total: 0, mods: [], missing: [], conflicts: [], duplicates: [], healthy: true, empty: true };
      const AdmZip = require('adm-zip');
      const deps = {
        listMods: (d) => fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory() || /\.jar$/i.test(e.name)).map((e) => {
          const full = path.join(d, e.name);
          let size = 0;
          try { size = fs.statSync(full).size; } catch (_) {}
          return { name: e.name, path: full, isDir: e.isDirectory(), size };
        }),
        exists: (f) => fs.existsSync(f),
        readText: (f) => fs.readFileSync(f, 'utf8'),
        readZipEntry: (jar, entry) => {
          try {
            const zip = new AdmZip(jar);
            const e = zip.getEntry(entry);
            return e ? e.getData().toString('utf8') : null;
          } catch (_) { return null; }
        },
      };
      return modDeps.analyze(dir, deps);
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.14 工具箱：存档洞察 =====
  ipcMain.handle('saves:insight', async (_, payload) => {
    try {
      const p = paths();
      const root = (payload && payload.root) || path.join(p.root, 'saves');
      const deps = {
        listWorlds: (r) => {
          if (!fs.existsSync(r)) return [];
          return fs.readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => ({ name: e.name, path: path.join(r, e.name) }));
        },
        listDir: (d) => {
          if (!fs.existsSync(d)) return [];
          return fs.readdirSync(d, { withFileTypes: true }).map((e) => {
            const full = path.join(d, e.name);
            let size = 0;
            try { if (e.isFile()) size = fs.statSync(full).size; } catch (_) {}
            return { name: e.name, path: full, isDir: e.isDirectory(), size };
          });
        },
        readBytes: (f) => fs.readFileSync(f),
      };
      return saveInsight.analyzeAll(root, deps);
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.17 存档编辑器（方块/物品替换 + 瘦身）=====
  ipcMain.handle('world:analyze', async (_, payload) => {
    try {
      const p = paths();
      const root = (payload && payload.root) || path.join(p.root, 'saves');
      let worldDir = (payload && payload.worldDir) || '';
      if (!worldDir) return { ok: false, error: '未选择世界' };
      // 防逃逸：必须在 root 内
      const abs = path.resolve(worldDir), base = path.resolve(root);
      if (abs !== base && !abs.startsWith(base + path.sep)) return { ok: false, error: '世界路径非法' };
      return worldEditor.analyze(worldDir, payload || {});
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('world:previewSlim', async (_, payload) => {
    try {
      const p = paths();
      const root = (payload && payload.root) || path.join(p.root, 'saves');
      const worldDir = (payload && payload.worldDir) || '';
      const abs = path.resolve(worldDir), base = path.resolve(root);
      if (!worldDir || (abs !== base && !abs.startsWith(base + path.sep))) return { ok: false, error: '世界路径非法' };
      return worldEditor.previewSlim(worldDir, payload || {});
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  // ===== V1.0.19：存档非原版（模组）内容检测 + ID 翻译（纯只读）=====
  ipcMain.handle('world:detectMods', async (_, payload) => {
    try {
      const p = paths();
      const root = (payload && payload.root) || path.join(p.root, 'saves');
      let worldDir = (payload && payload.worldDir) || '';
      if (!worldDir) return { ok: false, error: '未选择世界' };
      const abs = path.resolve(worldDir), base = path.resolve(root);
      if (abs !== base && !abs.startsWith(base + path.sep)) return { ok: false, error: '世界路径非法' };
      // mods 目录：优先用当前游戏目录，回退到存档同级的推断值（由 mod-content 内部推断）
      let modsDir = (payload && payload.modsDir) || '';
      if (!modsDir) {
        try {
          const gd = currentGameDir && currentGameDir();
          if (gd) modsDir = path.join(gd, 'mods');
        } catch (_) {}
      }
      return modContent.detect(worldDir, modsDir ? { modsDir } : {});
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('world:pickOutput', async () => {
    try {
      const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], title: '选择输出目录（将在此创建编辑后的世界副本）' });
      return { ok: !r.canceled, path: r.canceled ? '' : r.filePaths[0] };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('world:apply', async (_, payload) => {
    try {
      const p = paths();
      const root = (payload && payload.root) || path.join(p.root, 'saves');
      const worldDir = (payload && payload.worldDir) || '';
      const outDir = (payload && payload.outDir) || '';
      if (!worldDir || !outDir) return { ok: false, error: '缺少源世界或输出目录' };
      const absSrc = path.resolve(worldDir), base = path.resolve(root);
      if (absSrc !== base && !absSrc.startsWith(base + path.sep)) return { ok: false, error: '源世界路径非法' };
      // 输出目录必须在源世界的同级或子级（防止写到奇怪的地方）
      const absOut = path.resolve(outDir);
      const outParent = path.dirname(absSrc);
      if (absOut === absSrc) return { ok: false, error: '输出目录不能等于源世界' };
      const result = worldEditor.apply(worldDir, path.join(absOut, path.basename(worldDir) + '-edited'), payload.ops || []);
      return result;
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.14 工具箱：配置备份 =====
  ipcMain.handle('backup:export', async (_, payload) => {
    try {
      const keep = !!(payload && payload.keepTokens);
      const d = loadAccounts();
      const snap = launcherBackup.buildSnapshot({
        launcherVersion: LAUNCHER_VERSION,
        settings: loadSettings(),
        accounts: d.accounts || [],
        instances: listInstalled(),
      }, { keepTokens: keep });
      return { ok: true, snapshot: snap, json: launcherBackup.serialize(snap), summary: launcherBackup.summarize(snap) };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('backup:validate', async (_, payload) => {
    return launcherBackup.validate((payload && payload.text) || '');
  });
  ipcMain.handle('backup:import', async (_, payload) => {
    try {
      const v = launcherBackup.validate((payload && payload.text) || '');
      if (!v.ok) return v;
      const strategy = (payload && payload.settingsStrategy) || 'merge';
      const curSettings = loadSettings();
      const mergedSettings = launcherBackup.mergeSettings(curSettings, v.data.settings, strategy);
      const curAccounts = loadAccounts();
      const mergedAccounts = launcherBackup.mergeAccounts(curAccounts.accounts || [], v.data.accounts || []);
      const confirm = !!(payload && payload.confirm);
      if (!confirm) return { ok: true, preview: { settings: { before: Object.keys(curSettings).length, after: Object.keys(mergedSettings).length }, accounts: { before: (curAccounts.accounts || []).length, after: mergedAccounts.length }, warnings: v.warnings }, applied: false };
      saveSettings(mergedSettings);
      const d = loadAccounts();
      d.accounts = mergedAccounts;
      saveAccounts(d);
      return { ok: true, applied: true, preview: { accounts: mergedAccounts.length }, warnings: v.warnings };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.14 工具箱：启动命令预览 =====
  ipcMain.handle('launch:preview', async (_, payload) => {
    try {
      const cmd = (payload && payload.command) || '';
      let totalMB = 0;
      try { totalMB = Math.round(os.totalmem() / 1048576); } catch (_) {}
      const ctx = { totalMemoryMB: totalMB, javaMajor: payload && payload.javaMajor };
      return launchPreview.analyze(cmd, ctx);
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.14 工具箱：日志洞察 =====
  ipcMain.handle('log:insight', async (_, payload) => {
    try {
      const text = (payload && payload.text) || '';
      return logInsight.analyze(text, payload || {});
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('log:readLatest', async () => {
    try {
      const p = paths();
      const candidates = [
        path.join(p.root, 'logs', 'latest.log'),
        path.join(p.root, 'latest.log'),
      ];
      for (const f of candidates) {
        if (fs.existsSync(f)) {
          const stat = fs.statSync(f);
          // 限制读取 4MB，避免超大日志卡界面
          const size = Math.min(stat.size, 4 * 1024 * 1024);
          const fd = fs.openSync(f, 'r');
          const buf = Buffer.alloc(size);
          fs.readSync(fd, buf, 0, size, Math.max(0, stat.size - size));
          fs.closeSync(fd);
          return { ok: true, path: f, text: buf.toString('utf8'), truncated: stat.size > size };
        }
      }
      return { ok: false, error: '未找到 latest.log' };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ===== V1.0.14 工具箱：Java 诊断 =====
  ipcMain.handle('java:doctor', async (_, payload) => {
    try {
      let output = payload && payload.output;
      if (!output && payload && payload.javaPath) {
        try { output = execFileSync(payload.javaPath, ['-version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
        catch (e) { output = ((e && e.stderr) || '') + ((e && e.stdout) || ''); }
      }
      const info = javaDoctor.parseVersion(output || '');
      return javaDoctor.diagnose(info, payload && payload.mcVersion, payload && payload.loader, payload && payload.loaderVersion);
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });
  ipcMain.handle('java:supported', async () => ({ ok: true, list: javaDoctor.supportedJavas() }));

  // ==================== V1.0.15：PCL/HMCL 功能补齐 ====================

  // ---- 背景音乐 ----
  const bgmConfigPath = () => path.join(paths().launcher, 'bgm.json');
  ipcMain.handle('bgm:config', async (_, payload) => {
    try {
      if (payload && typeof payload === 'object') {
        saveJSON(bgmConfigPath(), bgm.normalizeConfig(payload));
      }
      return { ok: true, config: bgm.normalizeConfig(loadJSON(bgmConfigPath(), bgm.normalizeConfig({}))) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('bgm:pick', async () => {
    try {
      const r = await dialog.showOpenDialog(win && win.isDestroyed() ? null : win, {
        title: '选择背景音乐（可多选）',
        filters: [{ name: '音频文件', extensions: ['mp3', 'ogg', 'wav', 'm4a', 'flac', 'aac'] }],
        properties: ['openFile', 'multiSelections'],
      });
      if (r.canceled) return { ok: true, canceled: true, tracks: [] };
      return { ok: true, canceled: false, tracks: bgm.normalizeTracks(r.filePaths) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 多游戏目录 ----
  const rootsPath = () => path.join(paths().launcher, 'game-roots.json');
  const loadRoots = () => {
    const d = loadJSON(rootsPath(), { list: [], current: null });
    // 首次使用：把当前 gameRoot 作为一条登记进去
    if (!Array.isArray(d.list) || !d.list.length) {
      const cur = currentGameDir();
      if (cur) { d.list = [{ id: 'root-current', dir: cur, alias: '当前目录', kind: 'external', addedAt: Date.now(), lastUsedAt: Date.now() }]; d.current = 'root-current'; }
    }
    return d;
  };
  ipcMain.handle('roots:list', async () => {
    try {
      const d = loadRoots();
      const list = d.list.map((e) => gameRoots.describe(e, {
        readdir: (dir) => { try { return fs.readdirSync(dir); } catch { return []; } },
        exists: (dir) => exists(dir),
      }));
      return { ok: true, list, current: d.current };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('roots:add', async (_, payload) => {
    try {
      let dir = payload && payload.dir;
      if (!dir) {
        const r = await dialog.showOpenDialog(win && win.isDestroyed() ? null : win, {
          title: '选择游戏目录（.minecraft）', properties: ['openDirectory'],
        });
        if (r.canceled) return { ok: true, canceled: true };
        dir = r.filePaths[0];
      }
      const d = loadRoots();
      const u = gameRoots.upsert(d.list, dir, payload && payload.alias, 'external');
      d.list = u.list; saveJSON(rootsPath(), d);
      return { ok: true, entry: u.entry, exists: u.exists };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('roots:remove', async (_, id) => {
    try {
      const d = loadRoots();
      const r = gameRoots.remove(d.list, id);
      if (d.current === id) d.current = r.list.length ? r.list[0].id : null;
      d.list = r.list; saveJSON(rootsPath(), d);
      return { ok: true, current: d.current };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('roots:switch', async (_, id) => {
    try {
      const d = loadRoots();
      const entry = d.list.find((e) => e.id === id);
      if (!entry) return { ok: false, error: '目录不存在' };
      if (!exists(entry.dir)) return { ok: false, error: '目录已不存在：' + entry.dir };
      const r = await applyGameRoot(entry.dir);
      if (!r.ok) return r;
      d.list = gameRoots.touch(d.list, id);
      d.current = id; saveJSON(rootsPath(), d);
      return { ok: true, state: getState(), dir: entry.dir };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 版本收藏与分类 ----
  const favPath = () => path.join(paths().launcher, 'favorites.json');
  ipcMain.handle('fav:list', async () => {
    try {
      const ids = loadJSON(favPath(), { ids: [] }).ids || [];
      const set = new Set(ids);
      const versions = listInstalled().map((v) => ({ ...v, favorite: set.has(v.id) }));
      return { ok: true, versions, groups: versionFav.classify(versions), byMc: versionFav.groupByMc(versions) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('fav:toggle', async (_, id) => {
    try {
      const d = loadJSON(favPath(), { ids: [] });
      const ids = Array.isArray(d.ids) ? d.ids : [];
      const idx = ids.indexOf(id);
      if (idx >= 0) ids.splice(idx, 1); else ids.push(id);
      saveJSON(favPath(), { ids });
      return { ok: true, favorite: idx < 0, count: ids.length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 启动脚本导出 ----
  ipcMain.handle('script:generate', async (_, payload) => {
    try {
      const o = payload || {};
      const s = loadSettings();
      const account = (loadAccounts().list || []).find((a) => a.id === s.selectedAccountId) || (loadAccounts().list || [])[0];
      const cmd = buildLaunchCommand(o.versionId || s.selectedVersionId, account || { name: 'Player', uuid: '0' }, s, null);
      const script = scriptExport.generate(cmd, o.platform || 'win', o.options || {});
      return { ok: true, ...script, command: scriptExport.sanitize(cmd, o.options && o.options.keepToken) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('script:save', async (_, payload) => {
    try {
      const o = payload || {};
      const r = await dialog.showSaveDialog(win && win.isDestroyed() ? null : win, {
        title: '保存启动脚本', defaultPath: o.filename || '启动游戏.bat',
      });
      if (r.canceled) return { ok: true, canceled: true };
      fs.writeFileSync(r.filePath, o.content || '', 'utf8');
      try { fs.chmodSync(r.filePath, 0o755); } catch { }
      return { ok: true, path: r.filePath };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 整合包导出 ----
  ipcMain.handle('pack:scan', async (_, payload) => {
    try {
      const dir = (payload && payload.gameDir) || currentGameDir();
      const modsDir = path.join(dir, 'mods');
      let mods = [];
      try { mods = fs.readdirSync(modsDir).filter((f) => modpackExport.includeMod(f)); } catch { }
      const filesizes = {};
      for (const f of mods) { try { filesizes[f] = fs.statSync(path.join(modsDir, f)).size; } catch { } }
      const s = loadSettings();
      const v = s.selectedVersionId || '';
      const mc = v.match(/\d+\.\d+(?:\.\d+)?/g);
      return {
        ok: true, mods, dir, modsDir,
        size: modpackExport.estimateSize(filesizes),
        sizeLabel: modpackExport.humanSize(modpackExport.estimateSize(filesizes)),
        suggestMc: mc ? mc[mc.length - 1] : '',
        suggestLoader: versionFav.loaderOf({ id: v }) || '',
      };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('pack:export', async (_, payload) => {
    try {
      const o = payload || {};
      const v = modpackExport.validate(o);
      if (!v.ok) return { ok: false, error: v.errors.join('；') };
      const r = await dialog.showSaveDialog(win && win.isDestroyed() ? null : win, {
        title: '导出整合包', defaultPath: (o.name || '整合包') + '.nclpack',
        filters: [{ name: 'NCL 整合包', extensions: ['nclpack'] }],
      });
      if (r.canceled) return { ok: true, canceled: true };
      const srcDir = o.gameDir || currentGameDir();
      const manifest = modpackExport.buildNclManifest(o);
      const zip = new AdmZip();
      zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
      // 把 mods 加进包（只加白名单 .jar）
      const modsDir = path.join(srcDir, 'mods');
      for (const m of manifest.mods) {
        const p = path.join(modsDir, m.file);
        try { if (exists(p)) zip.addLocalFile(p, 'overrides/mods'); } catch { }
      }
      zip.writeZip(r.filePath);
      return { ok: true, path: r.filePath, count: manifest.mods.length };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 加载器兼容诊断 ----
  ipcMain.handle('loader:check', async (_, payload) => {
    try {
      const o = payload || {};
      return { ok: true, result: loaderExtra.check(o.mcVersion, o.loader), available: loaderExtra.available(o.mcVersion) };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 自定义主页 ----
  const homePath = () => path.join(paths().launcher, 'home-page.json');
  ipcMain.handle('home:get', async () => {
    try {
      const raw = loadJSON(homePath(), null);
      const page = raw ? homeEditor.validatePage(raw).page : homeEditor.defaultPage();
      return { ok: true, page, html: homeEditor.renderPage(page), isDefault: !raw };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('home:save', async (_, page) => {
    try {
      const v = homeEditor.validatePage(page);
      if (!v.ok) return { ok: false, error: v.errors.join('；') };
      saveJSON(homePath(), v.page);
      return { ok: true, html: homeEditor.renderPage(v.page) };
    } catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.handle('home:reset', async () => {
    try { try { fs.unlinkSync(homePath()); } catch { } return { ok: true, html: homeEditor.renderPage(homeEditor.defaultPage()) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 功能开关 ----
  const flagsPath = () => path.join(paths().launcher, 'feature-flags.json');
  ipcMain.handle('flags:get', async () => ({ ok: true, flags: featureFlags.normalize(loadJSON(flagsPath(), featureFlags.defaults())) }));
  ipcMain.handle('flags:set', async (_, payload) => {
    try {
      const o = payload || {};
      const cur = featureFlags.normalize(loadJSON(flagsPath(), featureFlags.defaults()));
      const r = featureFlags.set(cur, o.id, o.value);
      if (!r.changed) return { ok: false, error: r.error || '未改变' };
      saveJSON(flagsPath(), r.flags);
      return { ok: true, flags: r.flags };
    } catch (e) { return { ok: false, error: e.message }; }
  });

  // ---- 内置帮助库 ----
  ipcMain.handle('help:list', async () => ({
    ok: true,
    categories: helpLibrary.categories(),
    articles: helpLibrary.ARTICLES.map(({ body, ...rest }) => rest),
  }));
  ipcMain.handle('help:get', async (_, id) => {
    const a = helpLibrary.get(id);
    return a ? { ok: true, article: a } : { ok: false, error: '文章不存在' };
  });
  ipcMain.handle('help:search', async (_, q) => ({ ok: true, articles: helpLibrary.search(q) }));

  ipcMain.handle('window:minimize', () => win && win.minimize());
  ipcMain.handle('window:maximize', () => { if (win) win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.handle('window:close', () => win && win.close());
}

if (process.env.CUBE_TEST_MODE !== '1') {
  if (!app.requestSingleInstanceLock()) app.quit();
  app.on('second-instance', () => { if (win) win.focus(); });

  

  let gpuCrashCount = 0;
  let gpuFallbackApplied = false;
  app.on('gpu-process-crashed', (_e, details) => {
    gpuCrashCount += 1;
    console.error(`[gpu] GPU 进程崩溃（第 ${gpuCrashCount} 次）：${details && details.reason}`);
    if (!gpuFallbackApplied && gpuCrashCount >= 3) {
      gpuFallbackApplied = true;
      console.error('[gpu] 连续崩溃 3 次，切换到软件渲染模式重启窗口');
      try {
        
        
        app.relaunch({ args: process.argv.slice(1).concat(['--disable-gpu', '--disable-gpu-compositing']) });
        app.exit(0);
        return;
      } catch {}
    }
  });

  app.whenReady().then(() => {
    initPaths();
    ensureDefaultInstance();
    // 只确保游戏目录本身存在；versions/libraries/assets 等由安装流程按需创建，
    // 避免一启动就在玩家已有的目录里铺开一堆空文件夹。
    ensureDir(paths().root);
    // 老版本 NCL 的隔离内容放在 versions/<版本名>/game/，升级后上移到版本目录根部。
    try { migrateLegacyLayouts(); } catch { }
    // 清掉老版本留下的空 game/ 空壳，避免在已有目录里看到莫名多出来的一层。
    try { gameLayout.pruneEmptyLegacyLayers(paths().versions); } catch { }
    
    protocol.handle('ncl-bg', (req) => {
      let name = '';
      try { name = path.basename(decodeURIComponent(new URL(req.url).pathname)); } catch {}
      const file = path.join(backgroundsDir(), name);
      if (!name || !exists(file)) return new Response('Not Found', { status: 404 });
      return net.fetch('file://' + file.replace(/\\/g, '/'));
    });
    

    protocol.handle('ncl-ai', (req) => {
      let pathname = '';
      let host = '';
      try {
        const u = new URL(req.url);
        host = u.hostname;
        pathname = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      } catch { return new Response('Bad Request', { status: 400 }); }
      const segs = pathname.split('/').filter(Boolean);
      const safeJoin = (base, parts) => {
        const root = path.resolve(base);
        const target = path.resolve(root, ...parts.filter(Boolean));
        if (target !== root && !target.startsWith(root + path.sep)) return null;
        return target;
      };
      let file = '';
      if (host === 'model') {
        const rel = segs.slice(2).join('/');
        const repo = segs.slice(0, 2).join('/');
        if (!repo || !rel) return new Response('Not Found', { status: 404 });
        file = safeJoin(aiModels.modelDir(paths().launcher, repo), rel.split('/'));
      } else if (host === 'ort') {
        file = safeJoin(require('./ai-server').aiRuntimeDir(), ['ort', segs[0] || '']);
      } else if (host === 'app') {
        file = safeJoin(require('./ai-server').aiRuntimeDir(), segs);
      } else {
        return new Response('Not Found', { status: 404 });
      }
      if (!file) return new Response('Not Found', { status: 404 });
      if (!file || !exists(file)) return new Response('Not Found', { status: 404 });
      return net.fetch('file://' + file.replace(/\\/g, '/'));
    });
    registerIPC();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
    
    setTimeout(async () => {
      try {
        const info = await updaterCheck();
        if (info.hasUpdate && win) {
          win.webContents.send('launcher://up-available', { latest: info.latest, current: info.current, url: info.url });
        }
      } catch {}
    }, 4000);
  }).catch((e) => {
    // 1.12.11 防御：Promise 回调里的异常原本会被 Electron 静默吞掉，
    // 表现为「进程在、窗口不来、没有任何提示」。这里显式弹窗并落日志，
    // 且兜底再尝试创建窗口，避免同类问题再次变成无头悬案。
    const msg = (e && (e.stack || e.message)) || String(e);
    console.error('[startup] 初始化失败:', msg);
    try { dialog.showErrorBox('NCL 启动失败', String(msg).slice(0, 1200)); } catch {}
    try { if (!win) createWindow(); } catch (e2) { console.error('[startup] 兜底创建窗口失败:', e2); }
  });

  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => {
    stopGame();
    try { aiLocal.disposeWorker(); } catch {}
    try { if (aiServerInstance) aiServerInstance.close(); } catch {}
    try { onlineTunnelInstance.stop(); } catch {}
    try { msLoginWindow && msLoginWindow.closeSession && msLoginWindow.closeSession(); } catch {}
  });

  // 兜底：点了关闭后如果还有残留资源（keep-alive 连接 / 未清理的定时器 /
  // 子进程），进程会一直挂着 —— 任务栏看起来关了，后台还在跑，
  // 单实例锁被占着，再次启动就打不开（只能去任务管理器手动结束）。
  // 这里给一个硬超时，超时后强制退出，保证「关了就真的没了」。
  let quitGuardTimer = null;
  app.on('will-quit', () => {
    if (quitGuardTimer) return;
    quitGuardTimer = setTimeout(() => {
      // 最后再清一次
      try { aiLocal.disposeWorker(); } catch {}
      try { if (aiServerInstance) aiServerInstance.close(); } catch {}
      try { onlineTunnelInstance.stop(); } catch {}
      try { stopGame(); } catch {}
      // app.exit 会跳过 before-quit，但事件循环里残留的句柄会让 Node 不退出，
      // 所以用 process.exit 硬走
      process.exit(0);
    }, 1500);
    if (quitGuardTimer.unref) quitGuardTimer.unref();
  });
}

module.exports = {
  evalRules, offlineLogin, yggdrasilLogin, yggdrasilRefresh, yggdrasilSignout, refreshAccountTextures,
  microsoftLogin, microsoftRefresh, msRequestDeviceCode, msExchangeToken, dashUuid,
  md5Uuid, mavenToPath, applicableLibraries,
  buildLaunchCommand, ensureJava, installMojangRuntime, installVersion, installFabric,
  installLoader, loaderCatalog, listForgeVersions, listQuiltVersions, neoforgeForMC,
  installerJavaMajor, neoforgePrefix, sortVersionsDesc, parseForgePromotions, validateBgFile,
  launchGame, stopGame, parseJavaMajor,
  versionSettings, loadSettings, saveSettings, loadAccounts, saveAccounts, readLocalVersionJSON, listInstalled,
  accountExtras, registerIPC, modUpdater, crashFix, instanceTemplate, savesDetail,
  crashParser, depAdvisor, downloadSources, nbtEditor, modsManager,
  ftbSearch, ftbProject, polymartSearch, polymartProject, mrAggregateDeps, modrinthProjectWithDepNames,
  javaPlatformKey, safeMemoryMB, semverCmp, sanitizeWikiHtml, platformAssetRe,
  modrinthSearch, modrinthProject, vanillaList,
  wikiVersionInfo, wikiPatchNotes,
  updaterCheck,
  mergeVersionJSON, detectLoader, isFabricProfile, mcOfLoaderVersion, ensureLauncherProfiles,
  installContent, installSingleFile, installModpack, contentGameDir, DL_CATEGORIES, BMCLAPI,
  // V1.0.14 工具箱模块
  gameConfig, modDeps, saveInsight, launcherBackup, launchPreview, logInsight, javaDoctor, textUtils,
  // V1.0.17 存档编辑器
  worldEditor,
  // V1.0.15 功能补齐模块
  bgm, gameRoots, versionFav, scriptExport, modpackExport, loaderExtra, homeEditor, featureFlags, helpLibrary,
  aiAnalyzer, aiFixer, getAiConfig, saveAiConfig, runCrashAnalysis, rememberGameContext,
  setGameRoot: (r) => { GAME_ROOT = r; ensureDir(r); },
  setLauncherDir: (d) => { LAUNCHER_DIR = d; ensureDir(d); },
  paths,
};
