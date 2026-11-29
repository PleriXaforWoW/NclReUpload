'use strict';
/**
 * 前置依赖提醒（离线、纯函数，全下载源统一）。
 *
 * 下载页各来源返回的依赖字段格式都不一样：
 *   - Modrinth：version.dependencies = [{ project_id, dependency_type: required|optional|incompatible }]
 *   - CurseForge：version.requiredDeps / detail.dependencies = [{ modId|name, relationType }]
 *   - 本地 jar 元数据：fabric.mod.json depends / mods.toml dependencies
 *   - FTB 整合包：index 里的 files 已自带，无需前置
 * 本模块把任意格式归一化成一份统一的「前置提醒」，供详情面板与安装前确认使用。
 *
 * 不联网、不读文件，纯函数，便于单测。
 */

/** CurseForge relationType: 1 嵌入 / 2 可选 / 3 必需 / 4 工具 / 5 include / 6 不兼容 */
const CF_RELATION = { 1: 'embedded', 2: 'optional', 3: 'required', 4: 'tool', 5: 'include', 6: 'incompatible' };

/**
 * 归一化一条依赖声明。
 * @returns {{id,name,kind,raw}|null}
 */
function normalizeDep(dep, source) {
  if (!dep) return null;
  if (typeof dep === 'string') {
    const id = dep.trim();
    return id ? { id, name: id, kind: 'required', raw: dep } : null;
  }
  const src = String(source || '');
  let id = '', name = '', kind = '';

  if (src === 'modrinth' || src === 'mrmirror' || dep.project_id || dep.dependency_type) {
    id = String(dep.project_id || dep.id || dep.slug || '');
    name = String(dep.name || dep.title || id || '');
    const t = String(dep.dependency_type || dep.type || '').toLowerCase();
    kind = t === 'incompatible' ? 'incompatible' : t === 'optional' ? 'optional' : t === 'embedded' ? 'embedded' : 'required';
  } else if (dep.relationType !== undefined) {
    id = String(dep.modId || dep.id || '');
    name = String(dep.name || dep.title || id || '');
    kind = CF_RELATION[Number(dep.relationType)] || (dep.required ? 'required' : 'optional');
  } else {
    id = String(dep.id || dep.modId || dep.modid || '');
    name = String(dep.name || dep.title || id || '');
    const t = String(dep.type || dep.kind || '').toLowerCase();
    if (dep.required === false || /optional|recommend|suggest/.test(t)) kind = 'optional';
    else if (/incompatible|conflict|break/.test(t)) kind = 'incompatible';
    else kind = 'required';
  }
  if (!id && !name) return null;
  if (!id) id = name;
  if (!name) name = id;
  return { id, name, kind, raw: dep };
}

/** 从「已安装集合」里判断某条依赖是否已满足。 */
function matchesInstalled(dep, installed) {
  const list = Array.isArray(installed) ? installed : [];
  const keys = [dep.id, dep.name].map((x) => String(x || '').toLowerCase().trim()).filter(Boolean);
  for (const it of list) {
    const s = String(typeof it === 'string' ? it : (it.id || it.modId || it.name || it.fileName || '')).toLowerCase();
    if (!s) continue;
    for (const k of keys) {
      if (!k) continue;
      // 只用「精确相等」或「已装 id 是依赖 id 的带后缀变体」（如 sodium-extra 之于 sodium）。
      // 绝不用 k.includes(s)：那会让短 id（已装 jei）错误满足长前置（jei-enchants），造成漏报；
      // 也不用无边界的 s.includes(k)：避免任意子串命中。
      if (s === k) return true;
      if (s.startsWith(k) && /^[-_@.]/.test(s.slice(k.length))) return true;
    }
  }
  return false;
}

/**
 * 生成前置提醒。
 * @param {object} input
 *   - source: 下载源 id，用于字段格式判断
 *   - deps: 任意格式的依赖数组（可传多个来源的混合）
 *   - version: 版本对象（会尝试读 version.dependencies / version.requiredDeps）
 *   - detail: 项目详情对象（会尝试读 detail.dependencies）
 *   - installed: 已安装模组标识数组
 *   - projectName: 当前项目名，用于提醒文案
 * @returns {object} 统一提醒结构
 */
function buildAdvisory(input) {
  const o = input || {};
  const source = String(o.source || 'modrinth');
  const raw = [];
  if (Array.isArray(o.deps)) raw.push(...o.deps);
  if (o.version) {
    if (Array.isArray(o.version.dependencies)) raw.push(...o.version.dependencies);
    if (Array.isArray(o.version.requiredDeps)) raw.push(...o.version.requiredDeps);
  }
  if (o.detail && Array.isArray(o.detail.dependencies)) raw.push(...o.detail.dependencies);

  const seen = new Set();
  const deps = [];
  for (const r of raw) {
    const d = normalizeDep(r, source);
    if (!d) continue;
    const key = d.kind + ':' + d.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    deps.push(d);
  }

  const items = deps.map((d) => ({ ...d, satisfied: matchesInstalled(d, o.installed || []) }));
  const required = items.filter((x) => x.kind === 'required');
  const optional = items.filter((x) => x.kind === 'optional');
  const incompatible = items.filter((x) => x.kind === 'incompatible');
  const embedded = items.filter((x) => x.kind === 'embedded' || x.kind === 'include' || x.kind === 'tool');
  const missing = required.filter((x) => !x.satisfied);

  const name = String(o.projectName || '该内容');
  const lines = [];
  if (missing.length) {
    lines.push(`「${name}」还需要 ${missing.length} 个必需前置：${missing.slice(0, 6).map((x) => x.name).join('、')}${missing.length > 6 ? ' 等' : ''}。`);
    lines.push('缺少前置会在启动加载阶段直接崩溃，安装前请先确认已装齐，或让启动器一并安装。');
  } else if (required.length) {
    lines.push(`「${name}」需要 ${required.length} 个必需前置，检测到均已安装。`);
  }
  if (incompatible.length) {
    lines.push(`注意：与 ${incompatible.map((x) => x.name).join('、')} 不兼容，同时安装会崩溃。`);
  }
  if (optional.length) {
    lines.push(`另有 ${optional.length} 个可选依赖：${optional.slice(0, 4).map((x) => x.name).join('、')}${optional.length > 4 ? ' 等' : ''}，按需安装。`);
  }
  if (!lines.length) lines.push(`「${name}」没有检测到额外的前置依赖声明。`);

  return {
    ok: true, source, projectName: name,
    items, required, optional, incompatible, embedded, missing,
    counts: {
      total: items.length, required: required.length, optional: optional.length,
      incompatible: incompatible.length, embedded: embedded.length, missing: missing.length,
      satisfied: items.filter((x) => x.satisfied).length,
    },
    level: incompatible.length ? 'danger' : missing.length ? 'warn' : 'ok',
    // 安装前是否需要弹确认
    needsConfirm: missing.length > 0 || incompatible.length > 0,
    title: incompatible.length ? '存在不兼容项' : missing.length ? `缺少 ${missing.length} 个必需前置` : '前置依赖已满足',
    notice: lines.join('\n'),
    summary: lines[0] || '',
  };
}

/**
 * 把 depcheck.scanMissingDeps 的离线扫描结果转成界面提醒文案。
 * @param {object} scan { modCount, missing:[{modId,range,requiredBy:[]}] }
 */
function fromLaunchScan(scan) {
  const s = scan || {};
  const missing = Array.isArray(s.missing) ? s.missing : [];
  if (!missing.length) {
    return { ok: true, level: 'ok', title: '未发现缺失前置', count: 0,
      notice: `已检查 ${s.modCount || 0} 个模组的前置依赖，未发现缺失的必需前置。`, lines: [] };
  }
  const lines = missing.map((m) => {
    const by = [...new Set((m.requiredBy || []).map((r) => r.name || r.modId))].join('、');
    return `${m.modId}${m.range ? '（版本 ' + m.range + '）' : ''} — 被 ${by || '未知模组'} 需要`;
  });
  return {
    ok: true, level: 'warn', title: `发现 ${missing.length} 个缺失的必需前置`, count: missing.length,
    notice: `启动前检测到 ${missing.length} 个缺失必需前置，直接启动很可能崩溃：\n${lines.join('\n')}\n建议到下载页补齐后再启动。`,
    lines,
  };
}

module.exports = { normalizeDep, matchesInstalled, buildAdvisory, fromLaunchScan, CF_RELATION };
