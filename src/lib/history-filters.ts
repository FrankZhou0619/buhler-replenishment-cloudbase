import type { Event, Item, Order } from './model';

export const operationLabels: Record<string, string> = {
  pending: '标记待补料', full: '确认补满', cancel: '撤销报缺', request: '下发叫料需求',
  urgent: '紧急叫料', email: '提交补料邮件', layout: '发布货架布局'
};

export type HistoryEntry = Event & { materials: string[]; locations: string[] };
type Filter = {
  id: string;
  label: string;
  input: 'date' | 'search' | 'select';
  placeholder?: string;
  matches: (entry: HistoryEntry, value: string) => boolean;
};

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const compact = (value: string) => normalize(value).replace(/\s+/g, '');
const chinaDayStart = (value: string) => Date.parse(`${value}T00:00:00+08:00`);

export const historyFilters: readonly Filter[] = [
  { id: 'from', label: '开始日期', input: 'date', matches: (entry, value) => Date.parse(entry.created_at) >= chinaDayStart(value) },
  { id: 'through', label: '结束日期', input: 'date', matches: (entry, value) => Date.parse(entry.created_at) < chinaDayStart(value) + 86_400_000 },
  { id: 'material', label: '客户料号', input: 'search', placeholder: '输入完整或部分料号', matches: (entry, value) => entry.materials.some(code => compact(code).includes(compact(value))) },
  { id: 'operator', label: '操作人', input: 'search', placeholder: '输入姓名', matches: (entry, value) => normalize(entry.operator).includes(normalize(value)) },
  { id: 'location', label: '库位', input: 'search', placeholder: '如 M4 或 4/23', matches: (entry, value) => entry.locations.some(location => compact(location).includes(compact(value))) },
  { id: 'action', label: '操作类型', input: 'select', matches: (entry, value) => entry.action === value },
];

export function historyEntries(events: readonly Event[], items: ReadonlyMap<string, Item>, orders: readonly Order[]): HistoryEntry[] {
  const ordersById = new Map(orders.map(order => [order.id, order]));
  return events.map(event => {
    const orderId = event.action === 'email' ? event.detail.split(' → ')[0] : event.detail || event.id;
    const order = ordersById.get(orderId) ?? ordersById.get(event.id);
    const orderItems = order?.items.filter(item => !event.location || item.BX === event.location) ?? [];
    const materials = orderItems.map(item => item.L);
    const locations = event.location ? [event.location] : orderItems.map(item => item.BX);
    const currentMaterial = items.get(event.location)?.L;
    return { ...event, locations, materials: [...new Set(materials.length ? materials : currentMaterial ? [currentMaterial] : [])] };
  });
}

export function searchHistory(entries: readonly HistoryEntry[], filters: Record<string, string>) {
  const active = historyFilters.filter(field => filters[field.id]?.trim());
  return entries.filter(entry => active.every(field => field.matches(entry, filters[field.id].trim())));
}
