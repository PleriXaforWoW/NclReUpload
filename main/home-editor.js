/**
 * home-editor.js — 自定义主页与帮助页内容（V1.0.15）
 *
 * PCL 用 XAML 让用户完全自定义主页，门槛很高。NCL 换个思路：
 * 用极简的"区块 + Markdown"描述主页/帮助页，用户不需要学 XAML，
 * 写几行配置就能加公告、快捷入口、说明文字。
 *
 * 纯逻辑：解析/校验/渲染成安全 HTML（白名单标签），不引入外部渲染库。
 */

/** 允许的 Markdown 子集标签（渲染后只保留这些） */
const SAFE_TAGS = ['h1', 'h2', 'h3', 'p', 'strong', 'em', 'code', 'pre', 'ul', 'ol', 'li', 'a', 'br', 'blockquote'];

/** HTML 转义 */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** 极简 Markdown → 安全 HTML（支持标题/粗体/斜体/行内代码/链接/列表/引用） */
function renderMarkdown(md) {
  const lines = String(md || '').split(/\r?\n/);
  const out = [];
  let inList = null;
  const closeList = () => { if (inList) { out.push(`</${inList}>`); inList = null; } };
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = line.match(/^(#{1,3})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`); continue; }
    const ul = line.match(/^[-*]\s+(.*)$/);
    if (ul) { if (inList !== 'ul') { closeList(); out.push('<ul>'); inList = 'ul'; } out.push(`<li>${inline(ul[1])}</li>`); continue; }
    const ol = line.match(/^\d+\.\s+(.*)$/);
    if (ol) { if (inList !== 'ol') { closeList(); out.push('<ol>'); inList = 'ol'; } out.push(`<li>${inline(ol[1])}</li>`); continue; }
    const q = line.match(/^>\s?(.*)$/);
    if (q) { closeList(); out.push(`<blockquote>${inline(q[1])}</blockquote>`); continue; }
    if (!line.trim()) { closeList(); continue; }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  return out.join('\n');
}

/** 校验主页配置（区块数组），返回归一化结果 */
function validatePage(input) {
  const o = input && typeof input === 'object' ? input : {};
  const errors = [];
  const blocks = [];
  const allowed = ['text', 'notice', 'links', 'heading'];
  for (const b of Array.isArray(o.blocks) ? o.blocks : []) {
    if (!b || typeof b !== 'object') continue;
    const type = allowed.includes(b.type) ? b.type : 'text';
    if (type === 'links') {
      const links = (Array.isArray(b.links) ? b.links : []).filter((l) => l && /^https?:\/\//.test(String(l.url || '')))
        .map((l) => ({ label: String(l.label || l.url).slice(0, 40), url: String(l.url) }));
      if (!links.length) { errors.push('链接区块至少需要一个 http(s) 链接'); continue; }
      blocks.push({ type, title: String(b.title || '快捷入口').slice(0, 40), links });
    } else if (type === 'heading') {
      blocks.push({ type, text: String(b.text || '').slice(0, 80) });
    } else {
      const text = String(b.text || '').slice(0, 20000);
      if (!text.trim()) { errors.push('文本内容不能为空'); continue; }
      blocks.push({ type, text });
    }
  }
  return { ok: errors.length === 0, errors, page: { title: String(o.title || '我的主页').slice(0, 60), blocks } };
}

/** 渲染整页为安全 HTML */
function renderPage(page) {
  const p = (page && page.page) || page || {};
  const parts = [`<h1>${esc(p.title || '我的主页')}</h1>`];
  for (const b of Array.isArray(p.blocks) ? p.blocks : []) {
    if (b.type === 'heading') parts.push(`<h2>${esc(b.text)}</h2>`);
    else if (b.type === 'links') {
      parts.push(`<h2>${esc(b.title)}</h2><ul>`);
      for (const l of b.links) parts.push(`<li><a href="${esc(l.url)}" target="_blank" rel="noopener">${esc(l.label)}</a></li>`);
      parts.push('</ul>');
    } else if (b.type === 'notice') {
      parts.push(`<blockquote>${renderMarkdown(b.text)}</blockquote>`);
    } else {
      parts.push(renderMarkdown(b.text));
    }
  }
  return parts.join('\n');
}

/** 默认主页内容（引导用） */
function defaultPage() {
  return {
    title: 'NCL 启动器',
    blocks: [
      { type: 'notice', text: '> 欢迎使用 NCL！在左侧选择版本，点『一键启动』即可开始游戏。' },
      { type: 'heading', text: '快速开始' },
      { type: 'text', text: '1. 到 **下载** 页安装 Minecraft 版本\n2. 到 **游戏** 页登录账号并选择版本\n3. 设置内存与 Java，点 **一键启动**' },
      { type: 'links', title: '相关链接', links: [
        { label: '源码仓库', url: 'https://github.com/911q2w3e1q/ncl' },
      ] },
    ],
  };
}

module.exports = { SAFE_TAGS, esc, renderMarkdown, validatePage, renderPage, defaultPage };
