import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from './api';
import { BRAND } from './branding';
import { Icon } from './components/Icon';
import { QuotePreview } from './components/QuotePreview';
import { QuotesPage } from './pages/QuotesPage';
import { QuoteEditor } from './pages/QuoteEditor';
import { ProductsPage } from './pages/ProductsPage';
import { CustomersPage } from './pages/CustomersPage';
import { SettingsPage } from './pages/SettingsPage';
import {
  DEFAULT_SETTINGS,
  bumpVersion,
  emptyData,
  nextQuoteNo,
  type AppData,
  type Quote,
} from './types';
import { buildQuoteHtml, quoteFileName } from './quoteDoc';
import { todayISO, uid } from './utils';

type Page = 'quotes' | 'products' | 'customers' | 'settings';
type Toast = { id: number; text: string; type: 'ok' | 'error' };

const PAGE_META: Record<Page, { title: string; sub: string }> = {
  quotes: { title: '报价单', sub: '按客户加成比例生成产品报价' },
  products: { title: '产品与零部件', sub: '维护产品结构及零部件标准成本' },
  customers: { title: '客户与加成', sub: '维护客户资料与默认加成比例' },
  settings: { title: '设置', sub: '公司信息与报价单默认参数' },
};

function normalize(raw: AppData | null): AppData {
  if (!raw) return emptyData();
  return {
    settings: { ...DEFAULT_SETTINGS, ...(raw.settings || {}) },
    products: Array.isArray(raw.products) ? raw.products : [],
    parts: Array.isArray(raw.parts) ? raw.parts : [],
    customers: Array.isArray(raw.customers) ? raw.customers : [],
    quotes: Array.isArray(raw.quotes) ? raw.quotes : [],
  };
}

function newQuote(data: AppData): Quote {
  const date = todayISO();
  const now = new Date().toISOString();
  return {
    id: uid(),
    quoteNo: nextQuoteNo(data.quotes, data.settings.quotePrefix, date),
    version: 'V1.0',
    customerId: '',
    customerName: '',
    contact: '',
    phone: '',
    quoter: data.settings.defaultQuoter,
    approver: data.settings.defaultApprover,
    date,
    validDays: data.settings.defaultValidDays,
    currency: data.settings.currency,
    items: [],
    remark: '',
    createdAt: now,
    updatedAt: now,
  };
}

export function App() {
  const [data, setData] = useState<AppData | null>(null);
  const [page, setPage] = useState<Page>('quotes');
  const [editing, setEditing] = useState<Quote | null>(null);
  const [preview, setPreview] = useState<Quote | null>(null);
  const [logoDataUrl, setLogoDataUrl] = useState('');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [savedAt, setSavedAt] = useState<string>('');
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    (async () => {
      const initial = normalize(await api.data.get());
      setData(initial);
      setLogoDataUrl(await api.app.logoDataUrl());
    })();
  }, []);

  const notify = useCallback((text: string, type: 'ok' | 'error' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev, { id, text, type }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, type === 'error' ? 4200 : 2600);
  }, []);

  const changeData = useCallback(
    (next: AppData) => {
      setData(next);
      setSavedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
      void api.data.set(next).then((res) => {
        if (res.ok === false) notify(`保存失败：${res.error}`, 'error');
      });
    },
    [notify],
  );

  const go = useCallback((p: Page) => {
    setEditing(null);
    setPage(p);
  }, []);

  const handleCreate = useCallback(() => {
    if (!data) return;
    setPage('quotes');
    setEditing(newQuote(data));
  }, [data]);

  const handleEdit = useCallback((q: Quote) => {
    setPage('quotes');
    setEditing({ ...q, items: q.items.map((it) => ({ ...it })) });
  }, []);

  const handleDuplicate = useCallback(
    (q: Quote) => {
      if (!data) return;
      const now = new Date().toISOString();
      const copy: Quote = {
        ...q,
        id: uid(),
        version: bumpVersion(q.version),
        date: todayISO(),
        items: q.items.map((it) => ({ ...it, id: uid() })),
        createdAt: now,
        updatedAt: now,
      };
      changeData({ ...data, quotes: [copy, ...data.quotes] });
      notify(`已创建新版本 ${copy.version}`);
      handleEdit(copy);
    },
    [data, changeData, notify, handleEdit],
  );

  const handleSaveQuote = useCallback(
    (q: Quote) => {
      if (!data) return;
      const exists = data.quotes.some((x) => x.id === q.id);
      const saved = { ...q, updatedAt: new Date().toISOString() };
      changeData({
        ...data,
        quotes: exists ? data.quotes.map((x) => (x.id === q.id ? saved : x)) : [saved, ...data.quotes],
      });
      setEditing(saved);
      notify('报价单已保存');
    },
    [data, changeData, notify],
  );

  const handleDelete = useCallback(
    (q: Quote) => {
      if (!data) return;
      if (!window.confirm(`确定删除报价单 ${q.quoteNo}（${q.version}）吗？删除后不可恢复。`)) return;
      changeData({ ...data, quotes: data.quotes.filter((x) => x.id !== q.id) });
      notify('报价单已删除');
    },
    [data, changeData, notify],
  );

  const handleExport = useCallback(
    async (q: Quote, kind: 'xlsx' | 'pdf') => {
      if (!data || exporting) return;
      setExporting(true);
      try {
        const res =
          kind === 'xlsx'
            ? await api.export.xlsx({
                defaultName: quoteFileName(q, 'xlsx'),
                quote: q,
                settings: data.settings,
              })
            : await api.export.pdf({
                defaultName: quoteFileName(q, 'pdf'),
                html: buildQuoteHtml(q, data.settings, logoDataUrl),
              });
        if (res.ok) notify(`已导出 ${kind === 'xlsx' ? 'Excel' : 'PDF'}：${res.filePath}`);
        else if (!res.canceled) notify(res.message || '导出失败', 'error');
      } catch (err) {
        notify(`导出失败：${String((err as Error)?.message || err)}`, 'error');
      } finally {
        setExporting(false);
      }
    },
    [data, exporting, logoDataUrl, notify],
  );

  const monthTotal = useMemo(() => {
    if (!data) return 0;
    const head = todayISO().slice(0, 7);
    return data.quotes
      .filter((q) => q.date.startsWith(head))
      .reduce((s, q) => s + q.items.reduce((a, it) => a + it.amount, 0), 0);
  }, [data]);

  if (!data) {
    return (
      <div className="boot">
        <img src={BRAND.logoUrl} alt={BRAND.name} />
        <div>正在加载报价数据…</div>
      </div>
    );
  }

  const meta = PAGE_META[page];
  const navItems: { key: Page; label: string; icon: 'quote' | 'product' | 'customer' | 'settings' }[] = [
    { key: 'quotes', label: '报价单', icon: 'quote' },
    { key: 'products', label: '产品与零部件', icon: 'product' },
    { key: 'customers', label: '客户与加成', icon: 'customer' },
    { key: 'settings', label: '设置', icon: 'settings' },
  ];

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <img src={BRAND.logoUrl} alt={BRAND.name} />
          <div className="brand-sub">{BRAND.productName}</div>
        </div>
        <nav className="nav">
          {navItems.map((n) => (
            <button
              key={n.key}
              className={`nav-item${page === n.key ? ' active' : ''}`}
              onClick={() => go(n.key)}
            >
              <Icon name={n.icon} />
              <span>{n.label}</span>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div>v{BRAND.version}</div>
          <div>{BRAND.copyright}</div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div>
            <h1>{editing ? '编辑报价单' : meta.title}</h1>
            <p>{editing ? editing.quoteNo : meta.sub}</p>
          </div>
          <div className="topbar-right">
            {savedAt && (
              <span className="save-state">
                <i />
                已自动保存 {savedAt}
              </span>
            )}
            <span className="today">{todayISO()}</span>
          </div>
        </header>

        <main className="content">
          {editing ? (
            <QuoteEditor
              key={editing.id}
              data={data}
              quote={editing}
              onSave={handleSaveQuote}
              onBack={() => setEditing(null)}
              onPreview={setPreview}
              onExport={handleExport}
              notify={notify}
            />
          ) : (
            <>
              {page === 'quotes' && (
                <QuotesPage
                  data={data}
                  monthTotal={monthTotal}
                  onCreate={handleCreate}
                  onEdit={handleEdit}
                  onDuplicate={handleDuplicate}
                  onDelete={handleDelete}
                  onPreview={setPreview}
                  onExport={handleExport}
                />
              )}
              {page === 'products' && <ProductsPage data={data} onChange={changeData} notify={notify} />}
              {page === 'customers' && <CustomersPage data={data} onChange={changeData} notify={notify} />}
              {page === 'settings' && <SettingsPage data={data} onChange={changeData} notify={notify} />}
            </>
          )}
        </main>
      </div>

      {preview && (
        <QuotePreview
          quote={preview}
          settings={data.settings}
          logoDataUrl={logoDataUrl}
          exporting={exporting}
          onClose={() => setPreview(null)}
          onExport={handleExport}
        />
      )}

      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.type}`}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
