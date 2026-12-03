export const inventoryLimit = 10_000;
export const inventoryBodyLimit = 512 * 1024;
export const inventorySources = ['vmi', 'shanghai'];

export function materialKey(value) {
  return typeof value === 'string' ? value.normalize('NFKC').replace(/\s+/gu, '').toUpperCase() : '';
}

export function inventoryQuantity(value) {
  if (typeof value === 'string') {
    const text = value.normalize('NFKC').trim();
    if (!/^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) && !/^\d{1,3}(?:,\d{3})+$/.test(text)) return null;
    value = Number(text.replaceAll(',', ''));
  }
  const rounded = Math.round(value);
  return typeof value === 'number' && value >= -1e-7 && Number.isSafeInteger(rounded) && Math.abs(value - rounded) <= 1e-6
    ? Math.max(0, rounded) : null;
}

function validMaterial(key) {
  return typeof key === 'string' && !!key && key.length <= 80 && !/[\u0000-\u001f\u007f]/.test(key) && !['0', '-', '#N/A'].includes(key);
}

export function parseInventoryRows(rows, source) {
  const isVmi = source === 'vmi';
  const header = rows.slice(0, 35).findIndex(([code, quantity, , , unit]) => isVmi
    ? ['新料号', '料号', '客户料号', '客户物料号'].includes(code) && quantity === 'VMI在库数'
    : ['客户料号', '客户物料号'].includes(code) && quantity === '库存' && /^inventory/i.test(unit));
  if (header < 0) throw new Error(isVmi ? '未找到 VMI 汇总表的 A 列料号与 G 列 VMI在库数。' : '未找到上海库存表的 K 列客户料号与 C 列库存。');

  const quantities = new Map();
  let incomplete = false;
  for (const [index, [code, value, sourceText, warehouse, unit]] of rows.entries()) {
    if (index <= header) continue;
    const key = materialKey(code);
    if (!code && !value && !warehouse) {
      if (!isVmi && /data may have been omitted|exceeded the allowed volume|数据.*省略/i.test(sourceText || '')) incomplete = true;
      continue;
    }
    const quantity = inventoryQuantity(value);
    const row = index + 1;
    if (!validMaterial(key) || quantity === null) throw new Error(`第 ${row} 行的料号或库存数量无效，请检查空值、公式和库存单位。`);
    if (!isVmi && (warehouse.toUpperCase() !== 'SHA' || unit.toLowerCase() !== 'pcs')) {
      throw new Error(`第 ${row} 行的仓库或库存单位无效，请使用 SHA 仓库的 pcs 库存。`);
    }
    if (isVmi && quantities.has(key)) throw new Error(`第 ${row} 行的 VMI 料号重复，请核对汇总表。`);
    const combined = (quantities.get(key) ?? 0) + quantity;
    if (!Number.isSafeInteger(combined)) throw new Error(`第 ${row} 行合计库存超出有效范围。`);
    quantities.set(key, combined);
  }
  if (!quantities.size || quantities.size > inventoryLimit) throw new Error('请导入 1 至 10,000 个有效料号。');
  return { items: Array.from(quantities), incomplete };
}

export function validateInventoryImport(body) {
  if (!body || !inventorySources.includes(body.source) || !Array.isArray(body.items) || !body.items.length ||
      body.items.length > inventoryLimit || typeof body.incomplete !== 'boolean' || (body.source === 'vmi' && body.incomplete)) return null;
  const seen = new Set();
  for (const item of body.items) {
    if (!Array.isArray(item) || item.length !== 2) return null;
    const [code, quantity] = item;
    if (!validMaterial(code) || code !== materialKey(code) || seen.has(code) || !Number.isSafeInteger(quantity) || quantity < 0) return null;
    seen.add(code);
  }
  return { source: body.source, items: body.items, incomplete: body.incomplete };
}

export function inventoryMeta(record) {
  return record ? { importedAt: record.importedAt, count: record.items.length, incomplete: record.incomplete } : null;
}

export function vmiStock(record, material) {
  const key = materialKey(material);
  const item = record?.items.find(([code]) => code === key);
  return item ? { quantity: item[1], importedAt: record.importedAt } : null;
}

export const replenishmentStates = {
  idle: { tone: 'blue', label: '满料' },
  completed: { tone: 'blue', label: '补料完成' },
  vmi: { tone: 'orange', label: '待补料 · VMI 库存充足' },
  shanghai: { tone: 'yellow', label: '待补料 · 上海仓库存充足' },
  shortage: { tone: 'red', label: '待补料 · 两仓库存不足' },
  unknown: { tone: 'white', label: '待补料 · 库存待确认' }
};

export function replenishmentStock(vmi, shanghai) {
  const vmiItems = new Map(vmi?.items);
  const shanghaiItems = new Map(shanghai?.items);
  return item => {
    const quantity = inventoryQuantity(item.BI);
    const material = materialKey(item.L);
    const availableVmi = vmiItems.get(material);
    if (quantity === null || quantity === 0 || availableVmi === undefined) return 'unknown';
    if (quantity <= availableVmi) return 'vmi';
    const availableShanghai = shanghaiItems.get(material);
    if (availableShanghai === undefined) return 'unknown';
    return quantity <= availableShanghai ? 'shanghai' : 'shortage';
  };
}
