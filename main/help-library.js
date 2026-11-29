/**
 * help-library.js — 内置帮助库（V1.0.15）
 *
 * PCL 有内置帮助库降低新手门槛。NCL 做一个自己的：结构化教程文章 + 搜索 + 分类，
 * 内容聚焦 NCL 自身功能（账号/下载/模组/内存/完整性/联机/AI），不是泛泛的 MC 百科。
 * 纯数据 + 纯函数，渲染层把它显示成帮助中心。
 */

/** 教程文章（精简但真实可用） */
const ARTICLES = [
  {
    id: 'start',
    category: '入门',
    title: '第一次启动游戏',
    tags: ['新手', '启动'],
    body: '1. 在【下载】页搜索并安装一个 Minecraft 版本（推荐 1.20.1）。\n2. 在【游戏】页登录账号：微软正版、离线或外置登录都可以。\n3. 选中刚装好的版本，设置内存（建议 2~4GB，按电脑配置来）。\n4. 点【一键启动】，首次启动会自动补全依赖文件，稍等即可进入游戏。',
  },
  {
    id: 'account',
    category: '账号',
    title: '账号登录与管理',
    tags: ['微软', '离线', '外置登录'],
    body: '微软账号：点登录后在浏览器完成验证即可，令牌会自动刷新。\n离线账号：直接填用户名，无需联网，但不能进正版服务器。\n外置登录：支持 LittleSkin 等 Yggdrasil 认证源。\n多账号可在账号列表里切换；导出备份默认脱敏，不含令牌。',
  },
  {
    id: 'download',
    category: '下载',
    title: '下载中心与多源加速',
    tags: ['下载', '镜像', '断点续传'],
    body: '下载中心支持原版、Fabric、Forge、NeoForge、Quilt 版本，以及模组/整合包/资源包。\nNCL 内置多个下载源（Modrinth、CurseForge、MCIM 镜像等），某个源慢或失败会自动切换。\n下载参数（并发数、重试、超时、校验）共 67 项，都可以在【设置 → 下载】里调整。\n大文件支持断点续传与 SHA1 校验，失败不会留下坏文件。',
  },
  {
    id: 'mods',
    category: '管理',
    title: '模组与整合包',
    tags: ['模组', '前置', '整合包'],
    body: '【管理】页可扫描已装模组，批量启用/禁用/删除，并检测缺失前置。\n工具箱里的【模组依赖分析】能查出版本冲突、重复模组和推荐但未安装的前置。\n整合包支持 .zip / .mrpack，导入时自动处理 manifest 并下载所需模组。\n想把当前配置分享给别人？用工具箱的【整合包导出】生成 .nclpack。',
  },
  {
    id: 'memory',
    category: '进阶',
    title: '内存优化（V1.0.12+）',
    tags: ['内存', '卡顿', '优化'],
    body: '启动游戏前可自动释放进程工作集，减少卡顿。\n工具箱【启动命令诊断】会检查 -Xmx 是否设置过大/过小、GC 参数是否合理。\n注意：内存不是越大越好。给太多反而会挤占系统内存导致卡顿，一般 2~4GB 足够大多数整合包。',
  },
  {
    id: 'integrity',
    category: '进阶',
    title: '完整性检查（V1.0.11+）',
    tags: ['校验', '修复', '损坏'],
    body: '游戏文件损坏、缺库、版本不全时，用【检查并修复游戏】做 SHA1 校验。\n快速校验在启动前自动进行，完整校验可手动触发并修复。\n校验过程可随时取消，不会卡死界面。',
  },
  {
    id: 'ai',
    category: '进阶',
    title: 'AI 报错分析',
    tags: ['崩溃', '日志', 'AI'],
    body: '游戏崩溃后，NCL 会解析崩溃报告并给出修复建议。\n可以在【设置 → AI】配置本地模型或云端接口；没有显卡也能用仅 CPU 模式。\n工具箱【日志洞察】能聚类高频报错、提取事件时间线，快速定位问题。',
  },
  {
    id: 'saves',
    category: '管理',
    title: '存档与 NBT 编辑',
    tags: ['存档', '备份', 'NBT'],
    body: '【管理】页可列出所有世界，做备份/恢复、导入导出，还能扫描其他启动器的存档。\nNBT 编辑器提供完整树结构、键名搜索、预设保存/应用，支持导入导出 JSON。\n工具箱【存档洞察】会统计世界大小、区块数，找出异常存档。改存档前建议先备份。',
  },
  {
    id: 'faq',
    category: '常见问题',
    title: '启动失败怎么办',
    tags: ['FAQ', '排错'],
    body: '按顺序排查：\n1. Java 版本对不对？1.18+ 要 Java 17，1.21 要 Java 21。\n2. 内存是否够？用工具箱【Java 兼容性诊断】检查。\n3. 模组是否冲突？用【模组依赖分析】查。\n4. 文件是否损坏？用【完整性检查】修。\n5. 还不行？把 latest.log 贴进【日志洞察】看聚类报错。',
  },
];

/** 分类列表 */
function categories() {
  const set = new Set();
  for (const a of ARTICLES) set.add(a.category);
  return Array.from(set);
}

/** 按分类取文章 */
function byCategory(cat) {
  if (!cat || cat === '全部') return ARTICLES.slice();
  return ARTICLES.filter((a) => a.category === cat);
}

/** 搜索（标题/标签/正文，大小写不敏感） */
function search(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return ARTICLES.slice();
  return ARTICLES.filter((a) =>
    [a.title, a.category, a.tags.join(' '), a.body].join(' ').toLowerCase().includes(q)
  );
}

/** 取单篇 + 相关文章（同分类） */
function get(id) {
  const a = ARTICLES.find((x) => x.id === id);
  if (!a) return null;
  const related = ARTICLES.filter((x) => x.id !== id && x.category === a.category).slice(0, 4);
  return { ...a, related };
}

module.exports = { ARTICLES, categories, byCategory, search, get };
