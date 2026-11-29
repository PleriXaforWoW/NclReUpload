'use strict';
/**
 * 崩溃日志结构化解析（离线、纯函数）。
 *
 * 把一大段 Java / Minecraft 崩溃日志拆成人能读懂的结构化报告：
 *   - 异常链（顶层异常 + Caused by 链）
 *   - 关键堆栈帧（滤掉 JDK / 反射噪音，保留游戏与模组帧）
 *   - 涉及的模组线索
 *   - 崩溃阶段（启动 / 加载 / 渲染 / 世界 / 网络 / 退出）
 *   - 运行环境（Java、游戏版本、加载器、内存、显卡、系统）
 *   - 关键日志行（FATAL / ERROR / 崩溃报告标题）
 *   - 中文摘要与排查方向
 *
 * 本模块不联网、不读文件、不依赖 Electron，纯函数供单测与界面调用。
 * 与 crash-fix.js 分工：这里负责「把日志变结构化」，规则库负责「匹配已知原因」。
 */

const NOISE_FRAME = /^(java|javax|jdk|sun|sunw|com\.sun|org\.lwjgl|org\.spongepowered\.asm|net\.minecraftforge\.fml\.common\.Launcher|cpw\.mods\.modlauncher|net\.fabricmc\.loader\.launch|io\.netty\.)/;
const MC_FRAME = /^(net\.minecraft|com\.mojang|net\.minecraftforge|net\.fabricmc\.(api|mc)|com\.mojang\.blaze3d)/;

const MOD_HINTS = [
  [/optifine/i, 'OptiFine'],
  [/jellysquid|sodium/i, 'Sodium'],
  [/irisshaders|oculus|iris\b/i, 'Iris / Oculus'],
  [/mezz\.jei|\bjei\b/i, 'JEI'],
  [/malilib|litematica|tweakeroo|minihud/i, 'Masa 系列（malilib 等）'],
  [/fabric\.api|fabricapi/i, 'Fabric API'],
  [/terrablender|biomesoplenty|oh?thebiomes/i, '地形 / 群系类模组'],
  [/create\b|com\.simibubi/i, 'Create'],
  [/twilightforest|betweenlands|galacticraft/i, '大型冒险类模组'],
  [/embeddium|rubidium|magnesium/i, '渲染优化类模组'],
  [/shader|glsl|iris|oculus/i, '光影 / 着色器'],
];

const PHASES = [
  { key: 'world', label: '世界 / 存档', re: /Ticking (entity|block entity|memory connection)|Exception in server tick loop|Loading world|Saving chunk|Generating chunk|Corrupted chunk|level\.dat|Encountered an unexpected exception|Watchdog/i },
  // 不要用裸 OpenGL / GLFW 做阶段判据：标准崩溃报告 System Details 段几乎都有
  // "OpenGL: <显卡>" 一行，会把网络/启动/存档类崩溃误判成渲染阶段。
  // 只保留带明确「失败/异常」语义的模式。
  { key: 'render', label: '渲染 / 图形', re: /Rendering (item|entity|overlay|block)|Upsetting OpenGL|Failed to (create|initialize) OpenGL|OpenGL (error|exception)|GLFW error|glfwInit failed|Framebuffer.*(error|failed)|Tessellat.*(error|exception)|Shader.*(error|failed|exception)|GLSL.*(error|failed)|Compile.*shader.*(failed|error)|OutOfMemory.*(texture|render)/i },
  { key: 'network', label: '网络 / 联机', re: /io\.netty|NetworkManager|Packet|handshake|Connection lost|Disconnected|InternalException.*packet|Failed to login|Authentication/i },
  { key: 'bootstrap', label: '启动 / 加载模组', re: /ModLoading|Mixin( |$|apply|Transformer)|InvalidMixinException|FabricLoader|Entrypoint|Pre-initialization|Constructing mod|Loading mod|Failed to load mod|Bootstrap|LaunchWrapper|ClassTransform|ModLauncher|DuplicateMod|Duplicate mod id|Missing mandatory|requires .* version|ForgeModLoader/i },
  { key: 'shutdown', label: '退出 / 关闭', re: /Shutting down|Stopping server|Closing.*(world|connection)|Saving and pausing/i },
];

/** 顶层异常 + Caused by / Suppressed 链。 */
function extractExceptions(text) {
  const lines = String(text || '').split(/\r?\n/);
  const top = /^\s*(?:[\w$.]+\.)?([\w$]*(?:Exception|Error|Throwable))(?:\s*:\s*(.*))?\s*$/;
  const caused = /^\s*Caused by:\s*(?:[\w$.]+\.)?([\w$]*(?:Exception|Error|Throwable))(?:\s*:\s*(.*))?\s*$/;
  const suppressed = /^\s*Suppressed:\s*(?:[\w$.]+\.)?([\w$]*(?:Exception|Error|Throwable))(?:\s*:\s*(.*))?\s*$/;
  const chain = [];
  let primary = null;
  for (const line of lines) {
    let m = caused.exec(line) || suppressed.exec(line);
    if (m) {
      chain.push({ type: m[1], message: (m[2] || '').trim(), via: /Suppressed/.test(line) ? 'suppressed' : 'causedBy' });
      continue;
    }
    m = top.exec(line);
    if (m && !primary) primary = { type: m[1], message: (m[2] || '').trim(), raw: line.trim() };
  }
  return { primary, chain };
}

/** 关键堆栈帧：滤掉 JDK/反射噪音，标出游戏帧与模组帧。 */
function extractFrames(text, limit = 24) {
  const out = [];
  const re = /^\s*(?:at\s+)?([\w$./]+)\.([\w$<>]+)\(([^)]*)\)\s*$/;
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = re.exec(line);
    if (!m) continue;
    let owner = m[1].replace(/\//g, '.');
    const method = m[2];
    const loc = m[3] || '';
    // 形如 java.base/17.0.1@… 或 xxx.jar//pkg.Class
    owner = owner.replace(/^[^/]*\//, '').replace(/^\d+\.?\d*@/, '');
    const cls = owner;
    const pkg = cls.slice(0, cls.lastIndexOf('.'));
    const isMc = MC_FRAME.test(cls);
    const isNoise = NOISE_FRAME.test(cls) || /^(sun\.|java\.lang\.reflect|net\.minecraft\.client\.resources)/.test(cls);
    const isMod = !isMc && !isNoise && !/^(net\.minecraftforge\.fml|net\.fabricmc\.loader|cpw\.mods|org\.spongepowered)/.test(cls);
    const fileM = /^([\w$]+\.java):(\d+)$/.exec(loc.trim());
    out.push({
      raw: line.trim(), cls, method, pkg,
      file: fileM ? fileM[1] : (loc.trim() || ''),
      line: fileM ? Number(fileM[2]) : null,
      isMc, isMod, isNoise,
    });
  }
  return { all: out, key: out.filter((f) => !f.isNoise).slice(0, limit) };
}

/**
 * 从堆栈包名与异常文本里推断"涉及到的模组"。
 * 关键防误诊原则：模组名只有在【强证据】里出现才算——
 *   强证据 = 异常行 / Caused by 行 / "Failed to load mod" 等点名句式 / 堆栈帧包名。
 * 普通日志行（如 "sodium config loaded ok"、"jei cached"、Note/INFO 行）一律不算证据，
 * 否则日志正文里随便提一句模组名就会被误报成"涉及的模组"。
 */
function guessMods(text, frames, exceptions) {
  const found = new Map();
  const add = (name, reason) => {
    const key = name.toLowerCase();
    if (!found.has(key)) found.set(key, { name, reason, hits: 1 });
    else found.get(key).hits++;
  };

  // 强证据文本：顶层异常 + Caused by 链（含其消息），不含正文里无关的 INFO/Note 行
  const strongLines = [];
  const ex = exceptions || {};
  if (ex.primary && ex.primary.raw) strongLines.push(ex.primary.raw);
  else if (ex.primary && ex.primary.type) strongLines.push(`${ex.primary.type} ${ex.primary.message || ''}`);
  for (const c of (ex.chain || [])) strongLines.push(`${c.type} ${c.message || ''}`);
  const strong = strongLines.join('\n');

  // 1) 点名句式：只认明确的加载失败/缺前置/依赖句式
  for (const re of [
    /(?:Failed to load mod|Missing mod|Required mod|Mod)\s*['"]([\w.\-]+)['"]/gi,
    /mod\s*['"]?([\w.\-]+)['"]?\s+requires/gi,
    /(?:requires|required by)\s*:?\s*(?:mod\s*)?['"]?([\w.\-]+)['"]?/gi,
  ]) {
    let m;
    while ((m = re.exec(strong))) add(m[1], '异常点名');
  }

  // 2) 堆栈帧包名（最强证据）
  for (const f of frames || []) {
    for (const [re, label] of MOD_HINTS) {
      if (re.test(f.cls)) { add(label, '堆栈帧 ' + f.cls); break; }
    }
  }

  // 3) 模组关键字：只在异常/Caused by 文本里匹配，且排除"正常加载"上下文
  for (const [re, label] of MOD_HINTS) {
    if (!re.test(strong)) continue;
    // 若该关键字出现处的上下文是"已正常加载/缓存"，则不算证据
    let ctxClean = false;
    for (const line of strong.split(/\r?\n/)) {
      if (!re.test(line)) continue;
      if (/\b(loaded ok|cached|config loaded|successfully|initialized)\b/i.test(line)) continue;
      ctxClean = true; break;
    }
    if (ctxClean) add(label, '异常文本关键字');
  }

  // 4) 通用兜底：取模组帧包名里最有辨识度的一段
  for (const f of (frames || []).filter((x) => x.isMod).slice(0, 8)) {
    const segs = f.pkg.split('.').filter((s) => s && !/^(com|net|org|io|me|dev|mod|mods|client|common|api|impl|lib|util|utils|core)$/i.test(s));
    if (segs.length) {
      const name = segs[Math.min(segs.length - 1, 1)] || segs[0];
      if (name && name.length > 2) add(name.replace(/[._-]/g, ' '), '堆栈包名 ' + f.pkg);
    }
  }
  return [...found.values()].sort((a, b) => b.hits - a.hits).slice(0, 8);
}

function detectPhase(text, description) {
  const t = (description || '') + '\n' + String(text || '');
  // Java 模块系统（JPMS）解析失败发生在 JVM 启动期。异常消息里常带 org.lwjgl.opengl
  // 等包名，会被「渲染」规则误命中，因此这里强制优先判为启动/加载阶段。
  if (/(?:[\w$.]*\.)?(?:ResolutionException|FindException|InvalidModuleDescriptorException|LayerInstantiationException)\b/i.test(t)) {
    return { key: 'bootstrap', label: '启动 / 加载模组' };
  }
  for (const p of PHASES) if (p.re.test(t)) return { key: p.key, label: p.label };
  return { key: 'runtime', label: '运行期 / 未知' };
}

function firstMatch(text, res) {
  for (const re of res) {
    const m = re.exec(String(text || ''));
    if (m) return (m[1] || m[0]).trim().slice(0, 120);
  }
  return '';
}

/** 提取运行环境信息；只从日志文本里读，读不到就留空。 */
function extractEnv(text) {
  const t = String(text || '');
  const g = (res) => firstMatch(t, res);
  return {
    java: g([/Java Version:\s*([^\n]+)/i, /java version\s+"([^"]+)"/i, /--java\s+(\S+)/i, /JRE version:\s*([^\n]+)/i]),
    mc: g([/Minecraft Version:\s*(\S+)/i, /--version\s+(\S+)/i, /\bminecraft[^\n]{0,20}?\b(1\.\d+(?:\.\d+)?)\b/i]),
    loader: g([/(fabric-loader[\w.\-]+)/i, /(forge[\w.\-]*\d[\w.\-]*)/i, /(neoforge[\w.\-]*)/i, /(quilt[\w.\-]*)/i]),
    forge: g([/Forge Version:\s*([^\n]+)/i, /forge[:\s]+([\d.]+)/i]),
    memory: g([/Memory:\s*([^\n]+)/i, /-Xmx(\d+[mMkKgG])/i]),
    gpu: g([/OpenGL:\s*([^\n]+)/i, /Renderer:\s*([^\n]+)/i, /(NVIDIA[^\n,]{0,40}|AMD[^\n,]{0,40}|Intel[^\n,]{0,30}Graphics)/i]),
    os: g([/Operating System:\s*([^\n]+)/i, /(Windows\s*\d+[\w.\s]*|Linux[^\n,]{0,20}|Mac OS X[^\n,]{0,20})/i]),
    launcher: g([/Launcher:\s*([^\n]+)/i]),
  };
}

/** 关键日志行：崩溃报告标题、Description、Stacktrace、FATAL/ERROR 行。 */
function extractHighlights(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.length > 260) continue;
    const level = /\b(FATAL|ERROR|SEVERE)\b/i.test(s) ? 'error'
      : /^\s*(Description|Stacktrace|Affected level|System Details|-- Head --)\s*:/i.test(s) ? 'head'
        : /\bWARN(ING)?\b/i.test(s) ? 'warn' : '';
    if (!level) continue;
    out.push({ level, text: s });
    if (out.length >= 30) break;
  }
  return out;
}

/** 按异常类型给排查方向。 */
function adviceFor(type, phase, env) {
  const t = String(type || '');
  const out = [];
  if (/OutOfMemoryError/i.test(t)) out.push('分配内存不足：在版本设置里把内存提到 4096 MB 以上，并检查大型材质包 / 光影。');
  else if (/UnsupportedClassVersionError|class file version/i.test(t)) out.push('Java 版本不匹配：1.16 及以下用 Java 8，1.17 用 16，1.18~1.20.4 用 17，1.20.5+ 用 21。');
  else if (/ResolutionException|FindException|InvalidModuleDescriptor|LayerInstantiation|java\.module/i.test(t)) out.push('Java 模块解析失败（ResolutionException）：JPMS 模块冲突/缺失，通常是 mods 里有重复 jar 或两个 mod 导出了同一个包。用对应 MC 版本的推荐 Java，逐个排查 mods 中的重复/同名 jar；也可在版本设置里关闭额外 JVM 模块参数后重试。');
  else if (/NoClassDefFoundError|ClassNotFoundException|NoSuchMethodError|NoSuchFieldError/i.test(t)) out.push('类 / 方法缺失：多半是缺少前置模组，或模组版本与当前游戏版本、加载器不匹配。');
  else if (/Mixin|InvalidMixin|MixinApply/i.test(t)) out.push('Mixin 注入失败：通常是两个模组改了同一处代码，或模组版本不配套；优先更新点名的模组。');
  else if (/IllegalAccessError|IncompatibleClassChange/i.test(t)) out.push('版本冲突：检查是否有模组是为别的游戏版本编译的。');
  else if (/NullPointerException/i.test(t)) out.push('空指针：记录崩溃阶段与堆栈里的模组，逐个更新或临时禁用排查。');
  else if (/StackOverflowError/i.test(t)) out.push('栈溢出：常见于模组递归或数据包循环，先禁用最近新增的模组。');
  else if (/GLFW|OpenGL|GLException/i.test(t)) out.push('图形初始化失败：更新显卡驱动，关闭光影，或改用窗口模式启动。');
  else if (/DuplicateMod|Duplicate mod id/i.test(t)) out.push('重复模组：mods 目录里存在相同 modId 的多个 jar，删掉旧的。');
  if (!out.length) out.push('把下面「关键堆栈帧」里最靠前的模组更新到适配当前游戏版本的版本，或临时单独禁用定位冲突源。');
  if (phase.key === 'world') out.push('崩溃发生在世界读写阶段：建议先备份存档，再排查实体 / 区块数据。');
  if (phase.key === 'render') out.push('崩溃发生在渲染阶段：优先检查光影包、显卡驱动与渲染优化类模组。');
  if (phase.key === 'bootstrap') out.push('崩溃发生在启动加载阶段：优先检查前置依赖是否齐全、加载器版本是否匹配。');
  if (env.memory && /OutOfMemory/i.test(t)) out.push(`日志里记录的内存信息：${env.memory}`);
  return out;
}

/**
 * 主入口：解析一段崩溃 / 运行日志。
 * @param {string} logText 日志全文或尾部
 * @param {object} opts 可选 { maxLines }
 * @returns {object} 结构化报告
 */
function parseCrashLog(logText, opts) {
  const o = opts || {};
  const rawLines = String(logText || '').split(/\r?\n/);
  const lines = rawLines.length;
  const text = o.maxLines ? rawLines.slice(-o.maxLines).join('\n') : String(logText || '');
  const { primary, chain } = extractExceptions(text);
  const { all, key } = extractFrames(text);
  const phase = detectPhase(text, firstMatch(text, [/Description:\s*([^\n]+)/i]));
  const description = firstMatch(text, [/Description:\s*([^\n]+)/i, /---- Minecraft Crash Report ----\s*\n+([^\n]+)/i]);
  const env = extractEnv(text);
  const mods = guessMods(text, key, { primary, chain });
  const highlights = extractHighlights(text);

  const type = primary ? primary.type : (chain[0] && chain[0].type) || '';
  // 排查方向要综合整条异常链：顶层常是 NPE/包装异常，根因往往在 Caused by 里
  // （例如 NoClassDefFoundError 说明缺前置）。
  const typeChain = [primary && primary.type, ...chain.map((c) => c.type)].filter(Boolean).join(' ');
  const matched = !!(primary || chain.length || key.length);
  // 严重度只看异常类型本身，绝不能扫整段日志正文——
  // 正文里一句无关的 "previous fatal warning" 不能把 IllegalArgumentException 升级成致命。
  const severity = /OutOfMemoryError|StackOverflowError|InternalError/i.test(typeChain) ? 'fatal'
    : matched ? 'error' : 'unknown';

  const parts = [];
  if (primary) parts.push(`${primary.type}${primary.message ? '：' + primary.message : ''}`);
  else if (chain.length) parts.push(`${chain[0].type}${chain[0].message ? '：' + chain[0].message : ''}`);
  parts.push(`崩溃阶段「${phase.label}」`);
  if (mods.length) parts.push(`可能涉及 ${mods.slice(0, 3).map((m) => m.name).join('、')}`);
  if (chain.length) parts.push(`另有 ${chain.length} 层原因链`);

  const summary = matched
    ? parts.join('；') + '。'
    : '未从日志中识别出标准异常堆栈，可能是正常退出或被外部终止；可查看原始日志与关键行。';

  return {
    ok: true, lines, analyzedLines: text.split(/\r?\n/).length,
    exception: primary, chain, frames: key, frameCount: all.length,
    typeChain, mods, phase, env, highlights, description,
    severity, matched, summary,
    advice: matched ? adviceFor(typeChain, phase, env) : [],
  };
}

/** 生成可复制的纯文本报告。 */
function formatReport(r) {
  if (!r || !r.ok) return '';
  const L = [];
  L.push('=== 崩溃日志解析报告 ===');
  L.push('');
  L.push('结论：' + r.summary);
  L.push(`严重度：${{ fatal: '致命', error: '错误', unknown: '未识别' }[r.severity] || r.severity}    崩溃阶段：${r.phase.label}`);
  if (r.description) L.push('崩溃描述：' + r.description);
  L.push('');
  if (r.exception) {
    L.push('【顶层异常】');
    L.push(`${r.exception.type}${r.exception.message ? ': ' + r.exception.message : ''}`);
  }
  if (r.chain.length) {
    L.push(''); L.push('【原因链】');
    r.chain.forEach((c, i) => L.push(`${i + 1}. (${c.via}) ${c.type}${c.message ? ': ' + c.message : ''}`));
  }
  if (r.mods.length) {
    L.push(''); L.push('【可能涉及的模组】');
    r.mods.forEach((m) => L.push(`- ${m.name}  （${m.reason}）`));
  }
  if (r.frames.length) {
    L.push(''); L.push('【关键堆栈帧】');
    r.frames.slice(0, 12).forEach((f) => L.push(`  at ${f.cls}.${f.method}(${f.file}${f.line ? ':' + f.line : ''})`));
  }
  const envLines = Object.entries(r.env).filter(([, v]) => v);
  if (envLines.length) {
    L.push(''); L.push('【运行环境】');
    const names = { java: 'Java', mc: '游戏版本', loader: '加载器', forge: 'Forge 版本', memory: '内存', gpu: '显卡 / 渲染器', os: '系统', launcher: '启动器标记' };
    envLines.forEach(([k, v]) => L.push(`${names[k] || k}: ${v}`));
  }
  if (r.advice.length) {
    L.push(''); L.push('【排查方向】');
    r.advice.forEach((a, i) => L.push(`${i + 1}. ${a}`));
  }
  L.push(''); L.push(`（共 ${r.lines} 行日志，本地离线解析，不上传任何数据）`);
  return L.join('\n');
}

module.exports = {
  parseCrashLog, formatReport,
  extractExceptions, extractFrames, guessMods, detectPhase, extractEnv, extractHighlights, adviceFor,
};
