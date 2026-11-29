'use strict';
/**
 * 下载选择（Download Console）参数定义 —— 单一数据源。
 * 主进程 require 本文件拿 DEFAULTS 与归一化；renderer 通过 dl:schema IPC 拿到 SCHEMA 后数据驱动渲染控件。
 * 纯数据，无 Node / DOM 依赖。
 *
 * 字段：id, label, desc, type(range|toggle|number|text|select), min, max, step, unit, options, def, group, expert
 * expert=true 的项默认折叠在「高级」里，避免首屏过长。
 */

const GROUPS = [
  { id: 'thread', label: '并发与线程', icon: '⇅' },
  { id: 'retry', label: '重试与容错', icon: '↻' },
  { id: 'timeout', label: '超时与速度', icon: '⏱' },
  { id: 'source', label: '镜像与下载源', icon: '⇄' },
  { id: 'verify', label: '校验与安全', icon: '✓' },
  { id: 'cache', label: '缓存与存储', icon: '▤' },
  { id: 'protocol', label: '网络与协议', icon: '⚙' },
];

const SCHEMA = [
  // ---- 并发与线程 ----
  { id: 'maxConcurrent', group: 'thread', label: '全局并发下载数', desc: '同时进行的下载任务上限。宽带大可适当调高，过高可能被服务器限流。', type: 'range', min: 1, max: 32, step: 1, unit: '路', def: 8 },
  { id: 'libConcurrency', group: 'thread', label: '依赖库并发数', desc: '安装游戏时同时下载的 .jar 依赖库数量。', type: 'range', min: 1, max: 32, step: 1, unit: '路', def: 8 },
  { id: 'assetConcurrency', group: 'thread', label: '资源文件并发数', desc: '同时下载的资源/纹理文件数量，SSD 可调高。', type: 'range', min: 1, max: 48, step: 1, unit: '路', def: 16 },
  { id: 'chunkThreads', group: 'thread', label: '单文件分片线程', desc: '单个大文件拆成几路并行下载。真实生效于多源加速引擎。', type: 'range', min: 1, max: 16, step: 1, unit: '路', def: 4 },
  { id: 'adaptiveThreads', group: 'thread', label: '自适应线程分配', desc: '按各源实时速度动态分配线程，快的源分到更多任务。', type: 'toggle', def: true },
  { id: 'threadSpeedWindow', group: 'thread', label: '测速采样窗口', desc: '计算各源速度所用的时间窗口，越短越灵敏、越久越稳。', type: 'range', min: 1, max: 30, step: 1, unit: '秒', def: 5, expert: true },
  { id: 'minChunkSize', group: 'thread', label: '最小分片大小', desc: '单个下载分片的最小字节数，太小会增加请求次数。', type: 'range', min: 1, max: 64, step: 1, unit: 'MB', def: 4, expert: true },
  { id: 'maxChunkSize', group: 'thread', label: '最大分片大小', desc: '单个下载分片的最大字节数。', type: 'range', min: 1, max: 256, step: 1, unit: 'MB', def: 32, expert: true },
  { id: 'sourceBalance', group: 'thread', label: '多源调度策略', desc: '多下载源之间如何分配任务：按速度加权 / 轮询 / 随机。', type: 'select', options: [['speed', '按速度加权（推荐）'], ['roundrobin', '轮询'], ['random', '随机']], def: 'speed' },
  { id: 'dynamicReassign', group: 'thread', label: '动态重分配分片', desc: '某源变慢时把未完成分片转给更快的源。', type: 'toggle', def: true, expert: true },

  // ---- 重试与容错 ----
  { id: 'maxRetries', group: 'retry', label: '最大重试次数', desc: '单个文件下载失败后的重试次数。真实生效。', type: 'range', min: 0, max: 10, step: 1, unit: '次', def: 3 },
  { id: 'retryDelay', group: 'retry', label: '重试基础延迟', desc: '每次重试前等待的基础时间。', type: 'range', min: 100, max: 5000, step: 100, unit: 'ms', def: 800, expert: true },
  { id: 'retryBackoff', group: 'retry', label: '重试退避倍数', desc: '每次失败后延迟按此倍数递增，避免猛冲被封。', type: 'range', min: 1, max: 5, step: 0.1, unit: '×', def: 1.5, expert: true },
  { id: 'retryJitter', group: 'retry', label: '重试随机抖动', desc: '给重试延迟加随机量，避免并发请求同一时刻重试。', type: 'toggle', def: true, expert: true },
  { id: 'failFast', group: 'retry', label: '快速失败', desc: '任一源失败立即整体失败，不再尝试其它源。', type: 'toggle', def: false, expert: true },
  { id: 'maxSourceFallback', group: 'retry', label: '最多换源次数', desc: '切换到备用下载源的最大次数。', type: 'range', min: 0, max: 10, step: 1, unit: '次', def: 5 },
  { id: 'autoFallback', group: 'retry', label: '失败自动换源', desc: '主源失败时自动尝试镜像/备用源。', type: 'toggle', def: true },
  { id: 'partialResume', group: 'retry', label: '断点续传', desc: '从已下载的部分继续，而不是从头重下。', type: 'toggle', def: true },
  { id: 'verifyAfterRetry', group: 'retry', label: '重试后重新校验', desc: '每次重试成功后重新做完整性校验。', type: 'toggle', def: true, expert: true },

  // ---- 超时与速度 ----
  { id: 'connectTimeout', group: 'timeout', label: '连接超时', desc: '建立连接的最长等待时间。', type: 'range', min: 5, max: 120, step: 5, unit: '秒', def: 30 },
  { id: 'readTimeout', group: 'timeout', label: '读取超时', desc: '单次请求的最长总时长，真实生效于下载引擎。', type: 'range', min: 10, max: 600, step: 10, unit: '秒', def: 120 },
  { id: 'totalTimeout', group: 'timeout', label: '任务总超时', desc: '整个安装任务的最长允许时间。', type: 'range', min: 1, max: 60, step: 1, unit: '分', def: 15, expert: true },
  { id: 'stallTimeout', group: 'timeout', label: '停滞超时', desc: '连续多少秒没有任何数据就判定卡死并换源。', type: 'range', min: 5, max: 120, step: 5, unit: '秒', def: 30 },
  { id: 'speedLimit', group: 'timeout', label: '下载限速', desc: '限制总下载速度，0 表示不限速。单位 KB/s。', type: 'number', min: 0, max: 100000, step: 1, unit: 'KB/s', def: 0 },
  { id: 'minSpeed', group: 'timeout', label: '最低速度阈值', desc: '速度长期低于该值视为该源不可用，0 表示关闭。', type: 'number', min: 0, max: 1000, step: 1, unit: 'KB/s', def: 0, expert: true },
  { id: 'speedSampleInterval', group: 'timeout', label: '测速刷新间隔', desc: '进度条速度数值的刷新频率。', type: 'range', min: 100, max: 2000, step: 100, unit: 'ms', def: 200, expert: true },
  { id: 'progressSmooth', group: 'timeout', label: '进度平滑显示', desc: '平滑进度条动画，避免百分比跳动。', type: 'toggle', def: true },
  { id: 'burstBoost', group: 'timeout', label: '突发加速', desc: '开始阶段短暂提高并发以快速探测带宽。', type: 'toggle', def: false, expert: true },

  // ---- 镜像与下载源 ----
  { id: 'preferMirror', group: 'source', label: '优先使用镜像源', desc: '下载时优先尝试镜像，失败再回落官方源。', type: 'toggle', def: false },
  { id: 'mirrorForVanilla', group: 'source', label: '原版走镜像', desc: '安装原版客户端时使用 BMCLAPI 镜像。', type: 'toggle', def: false },
  { id: 'mirrorForAssets', group: 'source', label: '资源文件走镜像', desc: '资源索引与纹理文件使用镜像加速。', type: 'toggle', def: true },
  { id: 'mirrorForLibraries', group: 'source', label: '依赖库走镜像', desc: '.jar 依赖库优先从镜像拉取。', type: 'toggle', def: true },
  { id: 'mirrorForLoader', group: 'source', label: '加载器走镜像', desc: 'Fabric/Forge/NeoForge 安装器与元数据走镜像。', type: 'toggle', def: true },
  { id: 'customMaven', group: 'source', label: '自定义 Maven 镜像', desc: '留空使用内置 BMCLAPI。填写后优先使用自定义地址。', type: 'text', def: '', expert: true },
  { id: 'customAssetBase', group: 'source', label: '自定义资源镜像', desc: '留空使用内置镜像。格式如 https://example.com/assets', type: 'text', def: '', expert: true },
  { id: 'sourceAutoDetect', group: 'source', label: '下载源自动探测', desc: '开始前探测各源可用性，跳过不可达的源。', type: 'toggle', def: true },
  { id: 'sourceHealthInterval', group: 'source', label: '源健康检查间隔', desc: '多久重新探测一次下载源状态。', type: 'range', min: 1, max: 60, step: 1, unit: '分', def: 10, expert: true },

  // ---- 校验与安全 ----
  { id: 'sha1Verify', group: 'verify', label: 'SHA1 完整性校验', desc: '下载完成后核对官方哈希，防止文件损坏或篡改。', type: 'toggle', def: true },
  { id: 'sizeVerify', group: 'verify', label: '文件大小校验', desc: '核对下载文件大小是否与声明一致。', type: 'toggle', def: true, expert: true },
  { id: 'retryOnHashFail', group: 'verify', label: '校验失败自动重下', desc: '哈希不符时删除并重下，而不是直接报错。', type: 'toggle', def: true },
  { id: 'skipVerify', group: 'verify', label: '跳过校验（加速）', desc: '完全跳过文件校验以换取速度，可能装入损坏文件。', type: 'toggle', def: false },
  { id: 'maxRedirect', group: 'verify', label: '最大重定向次数', desc: '跟随下载链接跳转的最大层数。', type: 'range', min: 1, max: 20, step: 1, unit: '次', def: 5, expert: true },
  { id: 'userAgent', group: 'verify', label: 'User-Agent', desc: '下载请求使用的客户端标识。', type: 'text', def: 'NCL-Downloader/1.0', expert: true },
  { id: 'referer', group: 'verify', label: 'Referer', desc: '部分源站需要来源页标识，留空则不发送。', type: 'text', def: '', expert: true },
  { id: 'allowInsecure', group: 'verify', label: '允许不安全连接', desc: '跳过 TLS 证书校验，仅特殊网络环境需要。', type: 'toggle', def: false, expert: true },

  // ---- 缓存与存储 ----
  { id: 'cacheEnabled', group: 'cache', label: '启用下载缓存', desc: '复用已下载且校验通过的文件，避免重复下载。', type: 'toggle', def: true },
  { id: 'cacheMaxMB', group: 'cache', label: '缓存容量上限', desc: '下载缓存占用的最大磁盘空间。', type: 'range', min: 100, max: 10000, step: 100, unit: 'MB', def: 2048, expert: true },
  { id: 'keepPartial', group: 'cache', label: '保留未完成分片', desc: '失败时保留 .part 文件供断点续传。', type: 'toggle', def: false, expert: true },
  { id: 'tempDir', group: 'cache', label: '临时目录', desc: '留空则使用系统临时目录。', type: 'text', def: '', expert: true },
  { id: 'atomicWrite', group: 'cache', label: '原子写入', desc: '下载完成才改名为正式文件，避免中途断电留下损坏文件。', type: 'toggle', def: true, expert: true },
  { id: 'dedupe', group: 'cache', label: '重复内容去重', desc: '相同哈希的文件只下载一次。', type: 'toggle', def: true, expert: true },
  { id: 'gcOnComplete', group: 'cache', label: '完成后清理临时文件', desc: '任务结束后自动删除残留的临时分片。', type: 'toggle', def: true },
  { id: 'verifyExisting', group: 'cache', label: '校验已存在文件', desc: '对磁盘上已有的文件也做一次校验再决定是否复用。', type: 'toggle', def: true, expert: true },

  // ---- 网络与协议 ----
  { id: 'httpVersion', group: 'protocol', label: 'HTTP 版本', desc: '自动协商 / 强制 HTTP 1.1 / 优先 HTTP 2。', type: 'select', options: [['auto', '自动'], ['1.1', 'HTTP 1.1'], ['2', '优先 HTTP 2']], def: 'auto', expert: true },
  { id: 'compression', group: 'protocol', label: '启用响应压缩', desc: '请求 gzip/br 压缩以节省流量。', type: 'toggle', def: true, expert: true },
  { id: 'keepAlive', group: 'protocol', label: '长连接复用', desc: '复用 TCP 连接减少握手开销。', type: 'toggle', def: true, expert: true },
  { id: 'dnsCache', group: 'protocol', label: 'DNS 缓存', desc: '缓存域名解析结果，减少解析延迟。', type: 'toggle', def: true, expert: true },
  { id: 'proxy', group: 'protocol', label: '代理服务器', desc: '格式 http://host:port 或 socks5://host:port，留空则不使用。', type: 'text', def: '', expert: true },
  { id: 'ipv6', group: 'protocol', label: 'IPv6 优先', desc: '在网络支持时优先使用 IPv6 地址。', type: 'toggle', def: false, expert: true },
  { id: 'tcpFastOpen', group: 'protocol', label: 'TCP 快速打开', desc: '在支持的平台上启用 TFO 以加快连接。', type: 'toggle', def: false, expert: true },
];

function buildDefaults() {
  const out = {};
  for (const f of SCHEMA) out[f.id] = f.def;
  return out;
}

// 归一化：只保留 schema 内的键，类型校正，避免损坏的 settings.json 污染下载引擎。
function normalize(raw) {
  const defs = buildDefaults();
  const out = {};
  for (const f of SCHEMA) {
    let v = raw && Object.prototype.hasOwnProperty.call(raw, f.id) ? raw[f.id] : defs[f.id];
    if (f.type === 'toggle') v = !!v;
    else if (f.type === 'range' || f.type === 'number') {
      v = Number(v);
      if (!Number.isFinite(v)) v = defs[f.id];
      if (f.min !== undefined && v < f.min) v = f.min;
      if (f.max !== undefined && v > f.max) v = f.max;
    } else if (f.type === 'select') {
      const allowed = (f.options || []).map((o) => o[0]);
      if (allowed.indexOf(String(v)) === -1) v = defs[f.id];
      else v = String(v);
    } else v = String(v === undefined || v === null ? '' : v);
    out[f.id] = v;
  }
  return out;
}

const DL_SCHEMA_API = { GROUPS, SCHEMA, buildDefaults, normalize };

// 主进程 require 时使用 CommonJS；浏览器预览模式挂到 window。
// 两边用同一份定义，避免 mock 与主进程 schema 漂移。
if (typeof module !== 'undefined' && module.exports) module.exports = DL_SCHEMA_API;
if (typeof window !== 'undefined') window.NCL_DL_SCHEMA = DL_SCHEMA_API;
