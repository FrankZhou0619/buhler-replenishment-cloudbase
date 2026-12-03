import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { UploadCloud, FileSpreadsheet, Warehouse, Search, CheckCircle2 } from 'lucide-react';
import { inventoryBodyLimit, materialKey, parseInventoryRows, type InventoryImport, type InventoryItem, type InventoryMeta, type InventorySource, type VmiStock } from '../../shared/inventory.mjs';
import { readFirstWorksheet } from '../lib/layout-workbook';

export type ShanghaiStock = InventoryMeta & { items: InventoryItem[] };
export type InventorySummary = Record<InventorySource, InventoryMeta | null>;
export const inventoryDate = (value: string) => new Date(value).toLocaleString('zh-CN', {
  timeZone: 'Asia/Shanghai', hour12: false
});

const forms = [
  { source: 'vmi', title: 'VMI 库存', sheet: 'VMI库存 汇总', columns: ['A', 'G'], description: '使用汇总表的 A 列料号和 G 列 VMI 在库数。' },
  { source: 'shanghai', title: '上海仓库存', sheet: 'Export', columns: ['K', 'C', 'A', 'B', 'J'], description: '使用 K 列客户料号和 C 列库存。相同料号的上海仓库存合计保存。' }
] as const;

export function InventorySettings({ getSummary, loadShanghai, upload }: {
  getSummary(): Promise<InventorySummary>;
  loadShanghai(): Promise<ShanghaiStock | null>;
  upload(data: InventoryImport): Promise<InventoryMeta>;
}) {
  const [summary, setSummary] = useState<InventorySummary>({ vmi: null, shanghai: null });
  const [stockVersion, setStockVersion] = useState(0);
  const [busy, setBusy] = useState<InventorySource | null>(null);
  const [files, setFiles] = useState<Partial<Record<InventorySource, File>>>({});
  const [dragging, setDragging] = useState<InventorySource | null>(null);
  function selectFile(source: InventorySource, file?: File) {
    setError('');
    setNotice('');
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.xlsx')) { setFiles(current => ({ ...current, [source]: undefined })); setError('请选择 .xlsx 格式的 Excel 文件。'); return; }
    setFiles(current => ({ ...current, [source]: file }));
  }
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    getSummary().then(value => { if (active) setSummary(value); })
      .catch(() => { if (active) setError('无法读取导入记录，请刷新后重试。'); });
    return () => { active = false; };
  }, [getSummary]);

  async function submit(event: FormEvent<HTMLFormElement>, form: typeof forms[number]) {
    event.preventDefault();
    if (busy) return;
    const element = event.currentTarget;
    const file = files[form.source];
    if (!file || !file.size) { setError('请选择库存 Excel 文件。'); return; }
    setBusy(form.source);
    setNotice('');
    setError('');
    try {
      const rows = await readFirstWorksheet(file, form.columns, form.sheet);
      const parsed = { source: form.source, ...parseInventoryRows(rows, form.source) };
      if (new TextEncoder().encode(JSON.stringify(parsed)).byteLength > inventoryBodyLimit) {
        throw new Error('库存数据过大，请检查导出范围后重试。');
      }
      const saved = await upload(parsed);
      setSummary(current => ({ ...current, [form.source]: saved }));
      if (form.source === 'shanghai') setStockVersion(version => version + 1);
      setNotice(form.title + '导入成功，共 ' + saved.count.toLocaleString('zh-CN') + ' 个料号。');
      element.reset();
      setFiles(current => ({ ...current, [form.source]: undefined }));
    } catch (e) { setError(e instanceof Error ? e.message : '导入失败，请重试。'); }
    finally { setBusy(null); }
  }

  return <div className="inventory-import">
    {error && <p className="error-banner" role="alert">{error}</p>}
    {notice && <p className="inventory-success" role="status">{notice}</p>}
    <div className="inventory-card-grid">
      {forms.map(form => {
        const record = summary[form.source];
        const file = files[form.source];
        return <section className="inventory-card" key={form.source}>
          <div className="inventory-card-heading"><span className="inventory-icon"><Warehouse size={21} /></span><div><h2>{form.title}</h2><p>{form.description}</p></div></div>
          <form className="inventory-form" onSubmit={e => void submit(e, form)}>
            <div className={'inventory-dropzone' + (dragging === form.source ? ' is-dragging' : '') + (file ? ' has-file' : '')}
              onDragEnter={event => { event.preventDefault(); if (!busy) setDragging(form.source); }}
              onDragOver={event => { event.preventDefault(); if (!busy) event.dataTransfer.dropEffect = 'copy'; }}
              onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(null); }}
              onDrop={event => { event.preventDefault(); setDragging(null); if (!busy) { const dropped = event.dataTransfer.files; if (dropped.length !== 1) setError('请一次选择一个 Excel 文件。'); else selectFile(form.source, dropped[0]); } }}>
              <span className="inventory-upload-icon">{file ? <FileSpreadsheet size={24} /> : <UploadCloud size={24} />}</span>
              <strong title={file?.name}>{file ? file.name : '拖拽文件到这里'}</strong>
              <span>{file ? '文件已选择，可以开始导入' : '或点击下方按钮选择 Excel 文件'}</span>
              <label className="inventory-choose">{file ? '重新选择' : '选择文件'}<input aria-label={'选择' + form.title + ' Excel 文件'} name="inventory" type="file" accept=".xlsx" disabled={busy !== null} onChange={event => { selectFile(form.source, event.target.files?.[0]); event.target.value = ''; }} /></label>
              <small>支持 .xlsx 文件</small>
            </div>
            <div className="inventory-card-bottom"><p>导入新文件将替换该仓库的现有库存</p><button className="primary-button" type="submit" disabled={busy !== null || !file}>{busy === form.source ? '正在导入…' : '导入' + form.title}</button></div>
            <div className="inventory-last"><CheckCircle2 size={16} /><span>{record ? '最近导入 ' + inventoryDate(record.importedAt) + ' · ' + record.count.toLocaleString('zh-CN') + ' 个料号' : '暂无导入记录'}</span></div>
            {record?.incomplete && <p className="error-banner" role="status">原表提示部分数据可能被省略。库存仅包含本次文件中的记录，请确认导出范围。</p>}
          </form>
        </section>;
      })}
    </div>
    <ShanghaiStockTable load={loadShanghai} version={stockVersion} />
  </div>;
}

const pageSize = 25;

function ShanghaiStockTable({ load, version }: { load(): Promise<ShanghaiStock | null>; version: number }) {
  const [snapshot, setSnapshot] = useState<ShanghaiStock | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [refresh, setRefresh] = useState(0);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    load().then(data => {
      if (!active) return;
      setSnapshot(data);
      setPage(1);
      setStatus('ready');
    }).catch(() => {
      if (!active) return;
      setSnapshot(null);
      setStatus('error');
    });
    return () => { active = false; };
  }, [load, version, refresh]);

  const sortedItems = useMemo(() => [...(snapshot?.items ?? [])].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })), [snapshot]);
  const term = materialKey(search);
  const matches = sortedItems.filter(([code]) => code.includes(term));
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const first = (page - 1) * pageSize;
  const rows = matches.slice(first, first + pageSize);

  return <section className="surface shanghai-stock" aria-labelledby="shanghai-stock-title" aria-busy={status === 'loading'}>
    <div className="section-top shanghai-stock-heading">
      <div><div className="inventory-table-title"><span className="inventory-icon"><Warehouse size={20} /></span><h2 id="shanghai-stock-title">上海仓库存明细</h2></div>
        <p>{status === 'ready' && snapshot ? '最近导入 ' + inventoryDate(snapshot.importedAt) + ' · 共 ' + snapshot.count.toLocaleString('zh-CN') + ' 个料号' : '查看最近一次导入的库存'}</p>
      </div>
      {status === 'ready' && snapshot && <label className="shanghai-stock-search">
        <span>搜索客户料号</span>
        <span className="inventory-search-box"><Search size={17} /><input type="search" placeholder="输入完整或部分料号" value={search} onChange={event => { setSearch(event.target.value); setPage(1); }} /></span>
      </label>}
    </div>
    {status === 'loading' && <p className="shanghai-stock-empty" role="status">正在读取上海仓库存…</p>}
    {status === 'error' && <div className="shanghai-stock-empty"><p role="alert">上海仓库存读取失败。</p>
      <button type="button" className="secondary-button" onClick={() => setRefresh(value => value + 1)}>重新读取</button>
    </div>}
    {status === 'ready' && !snapshot && <p className="shanghai-stock-empty">暂无上海仓库存，请先在上方导入文件。</p>}
    {status === 'ready' && snapshot && <>
      <div className="table-scroll shanghai-stock-scroll">
        <table aria-label="上海仓库存明细">
          <thead><tr><th scope="col">客户料号</th><th scope="col" className="number">库存合计 <small>pcs</small></th></tr></thead>
          <tbody>{rows.length ? rows.map(([code, quantity]) => <tr key={code}>
            <td className="mono">{code}</td>
            <td className="number"><span className={quantity ? 'shanghai-stock-qty' : 'shanghai-stock-zero'}>{quantity.toLocaleString('zh-CN')}</span> <span className="stock-unit">pcs</span></td>
          </tr>) : <tr><td colSpan={2}>找不到匹配的料号。</td></tr>}</tbody>
        </table>
      </div>
      <div className="shanghai-stock-footer">
        <span role="status">{rows.length ? `显示 ${first + 1}–${first + rows.length} / ${matches.length.toLocaleString('zh-CN')} 项` : '0 项匹配'}</span>
        {pages > 1 && <div className="shanghai-stock-pages" aria-label="上海仓库存分页">
          <button type="button" className="secondary-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page} / {pages}</span>
          <button type="button" className="secondary-button" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
      </div>
    </>}
  </section>;
}

export function VmiStockDetail({ location, load }: { location: string; load(location: string): Promise<VmiStock | null> }) {
  const [state, setState] = useState<{ location: string; value?: VmiStock | null; error?: boolean } | null>(null);
  useEffect(() => {
    let active = true;
    load(location).then(value => { if (active) setState({ location, value }); })
      .catch(() => { if (active) setState({ location, error: true }); });
    return () => { active = false; };
  }, [load, location]);
  const result = state?.location === location ? state : null;
  return <><dt>VMI 库存</dt><dd>{!result ? '读取中…' : result.error ? '库存暂不可用'
    : result.value ? <><b>{result.value.quantity.toLocaleString('zh-CN')} pcs</b><small>最近导入 {inventoryDate(result.value.importedAt)}</small></>
      : '暂无库存记录'}</dd></>;
}
