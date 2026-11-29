'use strict';
/**
 * 物品替换引擎（NCL V1.0.17）
 *
 * 自己按公开 Item/Block entity/Player 数据格式规范实现，不照抄任何项目。
 * 遍历并替换三类位置的物品堆栈：
 *   - 区块方块实体 block_entities[].Items（箱子/桶/漏斗等容器，含嵌套）
 *   - 区块实体 entities[].Items（掉落物、字、矿车等）与 Passengers 递归
 *   - 玩家数据 playerdata/*.dat 的 Inventory / EnderItems
 *
 * 版本差异处理：
 *   - 1.20.5+：数量字段 count(Int)、附加标签 components(Compound)
 *   - 1.20.4-：数量字段 Count(Byte)、附加标签 tag(Compound)
 *   - id 两种版本都是字符串命名空间（如 minecraft:diamond_sword）
 *
 * rules: [{ from, to, mode:'replace'|'delete' }]
 * delete 时把该物品堆栈从列表中移除（不是换成空气）。
 * 纯逻辑：输入输出都是 nbt-editor 文档对象，文件 IO 由 world-editor 负责。
 */

const nbt = require('./nbt-editor');
const T = nbt.T;
const lname = (s) => String(s == null ? '' : s).toLowerCase();

/** 从物品堆栈 compound 取 id 值 */
function stackId(node) {
  if (!node || node.t !== T.COMPOUND) return null;
  const e = node.v.find((x) => x.k === 'id' && x.n && x.n.t === T.STRING);
  return e ? lname(e.n.v) : null;
}

/** 设置物品堆栈的 id（保留数量、tag/components 等其它字段） */
function setStackId(node, newId) {
  const e = node.v.find((x) => x.k === 'id');
  if (e) e.n.v = String(newId);
  else node.v.unshift({ k: 'id', n: { t: T.STRING, v: String(newId) } });
}

/** 匹配规则：精确 / 省略 minecraft: 前缀 */
function matchId(actual, rule) {
  const a = lname(actual), r = lname(rule);
  if (!r || r === '*' || r === 'all') return true;
  if (a === r) return true;
  if (r.indexOf(':') < 0 && a.endsWith(':' + r)) return true;
  return false;
}

/** 递归处理一个物品列表节点（LIST of Compound）。返回本列表改动数 */
function processItemList(listNode, rules, report) {
  if (!listNode || listNode.t !== T.LIST) return 0;
  let changed = 0;
  const keep = [];
  for (const stack of listNode.v) {
    if (!stack || stack.t !== T.COMPOUND) { keep.push(stack); continue; }
    const id = stackId(stack);
    let deleted = false;
    if (id) {
      for (let r = 0; r < rules.length; r++) {
        const rule = rules[r];
        if (!matchId(id, rule.from)) continue;
        if (rule.mode === 'delete') {
          report.byRule[r].count++;
          report.matched++;
          changed++;
          deleted = true; // 丢弃该堆栈
          break;
        }
        const to = rule.to || 'minecraft:stone';
        if (lname(id) !== lname(to)) {
          setStackId(stack, to);
          report.byRule[r].count++;
          report.matched++;
          changed++;
        }
        break; // 替换后保留堆栈，继续处理嵌套组件
      }
    }
    if (!deleted) keep.push(stack);
    // 递归处理堆栈内嵌容器组件（1.20.5+ minecraft:container）
    const comp = stack.v.find((x) => x.k === 'components' && x.n && x.n.t === T.COMPOUND);
    if (comp) changed += processComponents(comp.n, rules, report);
    const tag = stack.v.find((x) => x.k === 'tag' && x.n && x.n.t === T.COMPOUND);
    if (tag) changed += processComponents(tag.n, rules, report);
  }
  listNode.v = keep;
  return changed;
}

/** 处理 components/tag 里的嵌套容器（block_entity 的 Items 等） */
function processComponents(compound, rules, report) {
  let changed = 0;
  for (const key of ['Items', 'items']) {
    const e = compound.v.find((x) => x.k === key && x.n && x.n.t === T.LIST);
    if (e) changed += processItemList(e.n, rules, report);
  }
  // minecraft:container 组件：列表元素 {slot, item:{...}}
  const container = compound.v.find((x) => x.k === 'minecraft:container' && x.n && x.n.t === T.LIST);
  if (container) {
    for (const ent of container.n.v) {
      if (!ent || ent.t !== T.COMPOUND) continue;
      const item = ent.v.find((x) => x.k === 'item' && x.n && x.n.t === T.COMPOUND);
      if (!item) continue;
      const id = stackId(item);
      if (!id) continue;
      for (let r = 0; r < rules.length; r++) {
        if (!matchId(id, rules[r].from)) continue;
        if (rules[r].mode === 'delete') {
          // 从 container 移除该项
          container.n.v = container.n.v.filter((x) => x !== ent);
          report.matched++; report.byRule[r].count++; changed++;
        } else {
          setStackId(item, rules[r].to || 'minecraft:stone');
          report.matched++; report.byRule[r].count++; changed++;
        }
        break;
      }
    }
  }
  return changed;
}

/** 递归处理实体（含 Passengers）的 Items / 手持等 */
function processEntity(entity, rules, report) {
  if (!entity || entity.t !== T.COMPOUND) return 0;
  let changed = 0;
  for (const key of ['Items', 'Inventory']) {
    const e = entity.v.find((x) => x.k === key && x.n && x.n.t === T.LIST);
    if (e) changed += processItemList(e.n, rules, report);
  }
  // 掉落物实体：id 字段就是物品 id（Item 实体）
  const entId = (() => {
    const e = entity.v.find((x) => x.k === 'id' && x.n && x.n.t === T.STRING);
    return e ? lname(e.n.v) : null;
  })();
  if (entId === 'minecraft:item') {
    const itemEntry = entity.v.find((x) => x.k === 'Item' && x.n && x.n.t === T.COMPOUND);
    const item = itemEntry ? itemEntry.n : null;
    if (item) {
      const iid = stackId(item);
      if (iid) {
        for (let r = 0; r < rules.length; r++) {
          if (!matchId(iid, rules[r].from)) continue;
          if (rules[r].mode === 'delete') {
            report.matched++; report.byRule[r].count++; changed++;
            // 删除整个实体由调用方处理：这里标记
            entity.__nclDelete = true;
          } else {
            setStackId(item, rules[r].to || 'minecraft:stone');
            report.matched++; report.byRule[r].count++; changed++;
          }
          break;
        }
      }
    }
  }
  // Passengers 递归（矿车/船上的乘客）
  const pass = entity.v.find((x) => x.k === 'Passengers' && x.n && x.n.t === T.LIST);
  if (pass) {
    for (const sub of pass.v) changed += processEntity(sub, rules, report);
    pass.v = pass.v.filter((e) => !e.__nclDelete);
  }
  return changed;
}

/**
 * 在单个区块文档上执行物品替换。
 * 返回 { changed, matched, byRule:[...] }，原地修改 doc。
 */
function replaceInChunk(doc, opts) {
  const rules = (opts && opts.rules) || [];
  const report = { changed: false, matched: 0, byRule: rules.map((r) => ({ from: r.from, to: r.to, count: 0 })), __rules: rules };
  if (!rules.length) return report;
  const root = doc.root;

  // block_entities（新旧键名）
  for (const key of ['block_entities', 'BlockEntities']) {
    const be = (root.v || []).find((x) => x.k === key && x.n && x.n.t === T.LIST);
    if (!be) continue;
    for (const ent of be.n.v) {
      if (!ent || ent.t !== T.COMPOUND) continue;
      for (const ik of ['Items', 'items']) {
        const items = ent.v.find((x) => x.k === ik && x.n && x.n.t === T.LIST);
        if (items) report.changed = processItemList(items.n, rules, report) > 0 || report.changed;
      }
      const comp = ent.v.find((x) => x.k === 'components' && x.n && x.n.t === T.COMPOUND);
      if (comp) report.changed = processComponents(comp.n, rules, report) > 0 || report.changed;
    }
  }

  // 区块内嵌实体（proto-chunk）
  for (const key of ['entities', 'Entities']) {
    const en = (root.v || []).find((x) => x.k === key && x.n && x.n.t === T.LIST);
    if (!en) continue;
    const before = en.n.v.length;
    for (const ent of en.n.v) processEntity(ent, rules, report);
    en.n.v = en.n.v.filter((e) => !e.__nclDelete);
    if (en.n.v.length !== before) report.changed = true;
  }

  delete report.__rules;
  if (report.matched) report.changed = true;
  return report;
}

/**
 * 在玩家 .dat 文档上执行物品替换（Inventory / EnderItems）。
 */
function replaceInPlayer(doc, opts) {
  const rules = (opts && opts.rules) || [];
  const report = { changed: false, matched: 0, byRule: rules.map((r) => ({ from: r.from, to: r.to, count: 0 })) };
  if (!rules.length) return report;
  const root = doc.root;
  for (const key of ['Inventory', 'EnderItems']) {
    const e = (root.v || []).find((x) => x.k === key && x.n && x.n.t === T.LIST);
    if (e) {
      const n = processItemList(e.n, rules, report);
      if (n) report.changed = true;
    }
  }
  if (report.matched) report.changed = true;
  return report;
}

module.exports = {
  lname, stackId, setStackId, matchId,
  processItemList, replaceInChunk, replaceInPlayer,
};
