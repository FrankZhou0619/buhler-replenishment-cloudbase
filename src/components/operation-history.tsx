import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Box, ClipboardList, History, Mail, PackageCheck, Search, Undo2 } from 'lucide-react';
import { historyEntries, historyFilters, operationLabels, searchHistory } from '../lib/history-filters';
import type { Event, Item, Order } from '../lib/model';

const preferenceKey = 'buhler-history-hidden-filters';
const noEvents: Event[] = [];
const noOrders: Order[] = [];
const actionIcons = { full: PackageCheck, request: ClipboardList, email: Mail, cancel: Undo2 };
const formatTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function OperationHistory({ events = noEvents, orders = noOrders, items, trial = false }: {
  events?: Event[];
  orders?: Order[];
  items: ReadonlyMap<string, Item>;
  trial?: boolean;
}) {
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [applied, setApplied] = useState<Record<string, string>>({});
  const [hidden, setHidden] = useState<string[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(preferenceKey) ?? '[]');
      if (Array.isArray(saved)) setHidden(historyFilters.filter(field => saved.includes(field.id)).map(field => field.id));
    } catch { /* The filters remain usable if storage is unavailable. */ }
  }, []);

  const visible = historyFilters.filter(field => !hidden.includes(field.id));
  const entries = useMemo(() => historyEntries(events, items, orders), [events, items, orders]);
  const results = useMemo(() => searchHistory(entries, applied), [entries, applied]);
  const actionOptions = Object.entries(operationLabels).filter(([action]) => !trial || action !== 'email');
  const hasFilters = Object.values(applied).some(value => value.trim());

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inputs.from && inputs.through && inputs.from > inputs.through) {
      setError('结束日期应等于或晚于开始日期。');
      return;
    }
    setError('');
    setApplied(inputs);
  }

  function toggleField(id: string, show: boolean) {
    const next = show ? hidden.filter(key => key !== id) : [...hidden, id];
    setHidden(next);
    if (!show) {
      setInputs(current => ({ ...current, [id]: '' }));
      setApplied(current => ({ ...current, [id]: '' }));
      setError('');
    }
    try { localStorage.setItem(preferenceKey, JSON.stringify(next)); } catch { /* Use the current selection in memory. */ }
  }

  return <section className="surface operation-history">
    <div className="section-top"><div><h2>操作流水</h2><p>{trial ? '本次试用操作' : '最近 150 条操作 · 中国标准时间（UTC+8）'}</p></div></div>
    <form className="history-search" onSubmit={applyFilters}>
      <div className="history-search-bar">
        <details className="history-field-settings">
          <summary>配置筛选项</summary>
          <div className="history-field-options">{historyFilters.map(field => <label key={field.id}>
            <input type="checkbox" checked={!hidden.includes(field.id)} onChange={event => toggleField(field.id, event.target.checked)} />{field.label}
          </label>)}</div>
        </details>
      </div>
      {visible.length > 0 && <div className="history-filter-grid">{visible.map(field => {
        const value = inputs[field.id] ?? '';
        const update = (value: string) => { setInputs(current => ({ ...current, [field.id]: value })); setError(''); };
        return <label key={field.id}><span>{field.label}</span>{field.input === 'select'
          ? <select value={value} onChange={event => update(event.target.value)}><option value="">全部操作</option>{actionOptions.map(([action, label]) => <option key={action} value={action}>{label}</option>)}</select>
          : <input type={field.input} value={value} placeholder={field.placeholder} onChange={event => update(event.target.value)} />}
        </label>;
      })}</div>}
      {error && <p className="history-filter-error" role="alert">{error}</p>}
      <div className="history-search-actions">
        <span role="status">{hasFilters ? `找到 ${results.length} 条匹配记录` : `共 ${entries.length} 条记录`}</span>
        {visible.length > 0 && <div>
          <button type="button" className="secondary-button" onClick={() => { setInputs({}); setApplied({}); setError(''); }}>重置</button>
          <button type="submit" className="primary-button"><Search size={16} aria-hidden="true" />查询</button>
        </div>}
      </div>
    </form>
    <div className="timeline">{results.length ? results.map(entry => {
      const timestamp = new Date(entry.created_at);
      const Icon = actionIcons[entry.action as keyof typeof actionIcons] ?? Box;
      const tone = entry.action === 'full' ? 'teal' : entry.action === 'pending' ? 'orange' : 'blue';
      return <div className="timeline-row" key={entry.id}>
        <span className={`timeline-icon ${tone}`}><Icon size={18} aria-hidden="true" /></span>
        <div><b>{operationLabels[entry.action] ?? entry.action}{entry.location && <span className="mono"> · {entry.location}</span>}</b>
          {entry.materials.length > 0 && <p className="mono">{entry.materials.join('、')}</p>}
          {entry.detail && (!entry.location || !entry.materials.length) && <p>{entry.detail}</p>}
        </div>
        <span className="timeline-user">{entry.operator || '未记录'}</span>
        <time dateTime={entry.created_at}>{Number.isNaN(timestamp.getTime()) ? '时间未记录' : formatTime.format(timestamp)}</time>
      </div>;
    }) : <div className="big-empty"><History size={42} strokeWidth={1.4} /><h3>{hasFilters ? '没有符合条件的记录' : '暂无操作记录'}</h3>
      <p>{hasFilters ? '可调整筛选条件后重新查询。' : '报缺、补料与清单操作会记录在这里。'}</p></div>}</div>
  </section>;
}
