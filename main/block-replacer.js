'use strict';
/**
 * 全图方块替换引擎（NCL V1.0.17）
 *
 * 自己按公开 Anvil/Chunk 格式规范实现，不照抄任何项目。
 * 核心策略：调色板替换法——绝大多数现代版本（1.13+）方块存在 section 的
 * block_states.palette 里，data 是指向调色板的打包索引。替换 A→B 时只需改
 * palette 里的方块 id，不必解压重排 4096 个索引，既快又不会破坏位打包。
 *
 * 支持格式：
 *   - 1.13~26.x：root.sections[] 或 root.Level.Sections[]，
 *     section.block_states.palette（compound{id,properties} 或 string）+ data(long[])
 *   - 1.13 之前（1.2.1~1.12）：section.Blocks(byte[],4096) + Data(byte[],4096)，
 *     数字 ID 替换需提供 id 映射表（因为数字 ID 随版本变化，内置常用表）
 *   - 若调色板里无完全匹配的 id，则把新方块作为新条目追加（保持 data 索引不变）
 *
 * 纯逻辑：输入/输出都是 nbt-editor 的文档对象 {rootName, root}，不碰文件 IO，
 * 附件由调用方（world-editor）负责复制世界、遍历 .mca、原子写回。
 */

const nbt = require('./nbt-editor');
const T = nbt.T;

/** 常用旧版数字方块 ID（1.12 及以前），仅覆盖高频方块；完整表由调用方可选注入 */
const LEGACY_IDS = {
  air: 0, stone: 1, grass: 2, dirt: 3, cobblestone: 4, oak_planks: 5,
  bedrock: 7, water: 9, lava: 11, sand: 12, gravel: 13, gold_ore: 14,
  iron_ore: 15, coal_ore: 16, oak_log: 17, oak_leaves: 18, sponge: 19,
  glass: 20, lapis_ore: 21, wool: 35, flower: 38, red_flower: 38,
  sandstone: 24, obsidian: 49, diamond_ore: 56, chest: 54, furnace: 62,
  iron_block: 42, gold_block: 41, diamond_block: 57, grass_path: 198,
};

function lname(s) { return String(s == null ? '' : s).toLowerCase(); }

/** 从 palette 条目取方块命名空间 id；支持 compound{id} 与纯字符串两种形式 */
function paletteId(entry) {
  if (!entry) return null;
  if (entry.t === T.STRING) return lname(entry.v);
  if (entry.t === T.COMPOUND) {
    const e = (entry.v || []).find((x) => x.k === 'id' || x.k === 'Name' || x.k === 'name');
    return e ? lname(e.n.v) : null;
  }
  return null;
}

/** 设置 palette 条目的方块 id，保留 properties（若匹配的是带属性的方块） */
function setPaletteId(entry, newId, keepProperties) {
  if (entry.t === T.STRING) {
    // 字符串形式只有默认状态；若目标带命名空间也用字符串
    entry.v = String(newId);
    return;
  }
  if (entry.t === T.COMPOUND) {
    const target = entry.v.find((x) => x.k === 'id' || x.k === 'Name' || x.k === 'name');
    const props = entry.v.find((x) => x.k === 'properties' || x.k === 'Properties');
    if (target) target.n.v = String(newId);
    else entry.v.push({ k: 'id', n: { t: T.STRING, v: String(newId) } });
    if (!keepProperties && props) {
      // 目标方块可能不支持原属性，清空属性避免校验报错（可选）
      entry.v = entry.v.filter((x) => x !== props);
    }
  }
}

/** 找到 root 下的 sections 列表（兼容新旧键名），返回 { holder, key, sectionsNode } */
function findSections(root) {
  const containers = [root, ...(root.v || []).filter((e) => e.n && e.n.t === T.COMPOUND).map((e) => e.n)];
  for (const holder of containers) {
    if (!holder || holder.t !== T.COMPOUND) continue;
    for (const key of ['sections', 'Sections']) {
      const e = (holder.v || []).find((x) => x.k === key && x.n && x.n.t === T.LIST);
      if (e) return { holder, key, sections: e.n };
    }
  }
  return null;
}

/** 在 section 里找 block_states / BlockStates 的 palette 节点 */
function findPalette(section) {
  if (!section || section.t !== T.COMPOUND) return null;
  for (const k of ['block_states', 'BlockStates']) {
    const bs = (section.v || []).find((x) => x.k === k && x.n && x.n.t === T.COMPOUND);
    if (!bs) continue;
    const pal = (bs.n.v || []).find((x) => x.k === 'palette' && x.n && x.n.t === T.LIST);
    if (pal) return pal.n;
  }
  return null;
}

/** 匹配规则：字符串相等，或带命名空间前缀的模糊匹配 */
function matchId(actual, rule) {
  const a = lname(actual), r = lname(rule);
  if (!r || r === '*' || r === 'all') return true;
  if (a === r) return true;
  // 允许只写方块名（省略 minecraft: 前缀）
  if (r.indexOf(':') < 0 && a.endsWith(':' + r)) return true;
  // 允许按前缀匹配 "minecraft:.*"? 不支持通配，保持精确
  return false;
}

/**
 * 在单个区块文档上执行方块替换。
 * opts.rules: [{ from, to, mode }] —— from=源方块id，to=目标方块id，mode='replace'|'delete'
 *   delete 时 to 可省略，统一替换为 air。
 * opts.legacyIds: 可选的数字ID映射（覆盖内置 LEGACY_IDS）。
 * 返回 { changed, matched, byRule:[{from,to,count}] }，并原地修改 doc。
 */
function replaceInChunk(doc, opts) {
  const rules = (opts && opts.rules) || [];
  const legacyIds = Object.assign({}, LEGACY_IDS, (opts && opts.legacyIds) || {});
  const report = { changed: false, matched: 0, byRule: rules.map((r) => ({ from: r.from, to: r.to, count: 0 })) };
  if (!rules.length) return report;
  const fsec = findSections(doc.root);
  if (!fsec) return report;

  for (const sec of fsec.sections.v) {
    if (!sec || sec.t !== T.COMPOUND) continue;

    // —— 现代 palette 格式（1.13+）——
    const palette = findPalette(sec);
    if (palette && palette.v && palette.v.length) {
      for (let i = 0; i < palette.v.length; i++) {
        const entry = palette.v[i];
        const id = paletteId(entry);
        if (id == null) continue;
        for (let r = 0; r < rules.length; r++) {
          const rule = rules[r];
          if (!matchId(id, rule.from)) continue;
          const to = rule.mode === 'delete' ? 'minecraft:air' : (rule.to || 'minecraft:air');
          if (lname(id) === lname(to)) continue;
          setPaletteId(entry, to, rule.mode !== 'delete');
          report.changed = true;
          report.matched++;
          report.byRule[r].count++;
          break; // 一个 palette 项只匹配一条规则
        }
      }
      continue;
    }

    // —— 旧版数字 ID 格式（1.12-）：Blocks + Data ——
    const blocks = (sec.v || []).find((x) => (x.k === 'Blocks') && x.n && x.n.t === T.BYTE_ARRAY);
    if (blocks) {
      // byte array 在 nbt-editor 里以 base64 字符串存放
      let arr;
      try { arr = Buffer.from(String(blocks.n.v || ''), 'base64'); } catch (_) { arr = null; }
      if (arr && arr.length) {
        for (let r = 0; r < rules.length; r++) {
          const rule = rules[r];
          const fromId = legacyIds[lname(rule.from)];
          if (fromId == null) continue;
          const toId = rule.mode === 'delete' ? 0 : (legacyIds[lname(rule.to)] != null ? legacyIds[lname(rule.to)] : fromId);
          for (let i = 0; i < arr.length; i++) {
            if ((arr[i] & 0xff) === fromId) { arr[i] = toId & 0xff; report.matched++; report.byRule[r].count++; }
          }
        }
        blocks.n.v = arr.toString('base64');
        if (report.matched) report.changed = true;
      }
    }
  }
  return report;
}

/** 统计区块里某方块的调色板出现情况（预览用，不改文档） */
function inspectChunk(doc, blockId) {
  const fsec = findSections(doc.root);
  const out = { sections: 0, paletteEntries: 0, matchedEntries: 0, ids: [] };
  if (!fsec) return out;
  for (const sec of fsec.sections.v) {
    const palette = findPalette(sec);
    if (!palette) continue;
    out.sections++;
    out.paletteEntries += palette.v.length;
    for (const entry of palette.v) {
      const id = paletteId(entry);
      if (id) {
        out.ids.push(id);
        if (matchId(id, blockId)) out.matchedEntries++;
      }
    }
  }
  return out;
}

module.exports = {
  LEGACY_IDS, lname, paletteId, setPaletteId, findSections, findPalette,
  matchId, replaceInChunk, inspectChunk,
};
