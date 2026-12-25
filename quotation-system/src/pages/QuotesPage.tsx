import { useMemo, useState } from 'react';
import type { AppData, Quote } from '../types';
import { fmtMoney } from '../utils';

export function QuotesPage({
  data,
  monthTotal,
  onCreate,
  onEdit,
  onDuplicate,
  onDelete,
  onPreview,
  onExport,
}: {
  data: AppData;
  monthTotal: number;
  onCreate: () => void;
  onEdit: (q: Quote) => void;
  onDuplicate: (q: Quote) => void;
  onDelete: (q: Quote) => void;
  onPreview: (q: Quote) => void;
  onExport: (q: Quote, kind: 'xlsx' | 'pdf') => void;
}) {
  const [keyword, setKeyword] = useState('');

  const quotes = useMemo(() => {
    const k = keyword.trim().toLowerCase();
    const list = [...data.quotes].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    if (!k) return list;
    return list.filter((q) =>
      [q.quoteNo, q.customerName, q.contact, q.quoter, q.approver, q.version]
        .join(' ')
        .toLowerCase()
        .includes(k),
    );
  }, [data.quotes, keyword]);

  const totalAmount = useMemo(
    () => data.quotes.reduce((s, q) => s + q.items.reduce((a, it) => a + it.amount, 0), 0),
    [data.quotes],
  );

  return (
    <div className="page">
      <div className="stats">
        <div className="stat">
          <span>报价单总数</span>
          <b>{data.quotes.length}</b>
        </div>
        <div className="stat">
          <span>本月报价金额</span>
          <b className="money">¥ {fmtMoney(monthTotal)}</b>
        </div>
        <div className="stat">
          <span>累计报价金额</span>
          <b className="money">¥ {fmtMoney(totalAmount)}</b>
        </div>
        <div className="stat">
          <span>客户 / 产品</span>
          <b>
            {data.customers.length} / {data.products.length}
          </b>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div className="card-title">报价单列表</div>
          <div className="toolbar">
            <input
              className="search"
              placeholder="搜索单号 / 客户 / 报价人…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
            <button className="btn-primary" onClick={onCreate}>
              + 新建报价单
            </button>
          </div>
        </div>

        {quotes.length === 0 ? (
          <div className="empty">
            <p>{data.quotes.length === 0 ? '还没有报价单' : '没有匹配的报价单'}</p>
            <span>
              {data.quotes.length === 0
                ? '先维护产品零部件标准成本与客户加成比例，再创建第一份报价单'
                : '换个关键词试试'}
            </span>
            {data.quotes.length === 0 && (
              <button className="btn-primary" onClick={onCreate} style={{ marginTop: 14 }}>
                新建报价单
              </button>
            )}
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>报价单号</th>
                  <th>版本</th>
                  <th>客户名称</th>
                  <th>联系人</th>
                  <th>报价人</th>
                  <th>审批人</th>
                  <th>日期</th>
                  <th className="num">报价合计</th>
                  <th className="ops">操作</th>
                </tr>
              </thead>
              <tbody>
                {quotes.map((q) => (
                  <tr key={q.id}>
                    <td className="mono strong">{q.quoteNo}</td>
                    <td>
                      <span className="badge">{q.version}</span>
                    </td>
                    <td>{q.customerName || <i className="muted">未选择</i>}</td>
                    <td>{q.contact || <i className="muted">—</i>}</td>
                    <td>{q.quoter || <i className="muted">—</i>}</td>
                    <td>{q.approver || <i className="muted">—</i>}</td>
                    <td className="mono">{q.date}</td>
                    <td className="num strong">
                      ¥ {fmtMoney(q.items.reduce((s, it) => s + it.amount, 0))}
                    </td>
                    <td className="ops">
                      <div className="row-actions">
                        <button className="link-btn" onClick={() => onEdit(q)}>
                          编辑
                        </button>
                        <button className="link-btn" onClick={() => onPreview(q)}>
                          预览
                        </button>
                        <button className="link-btn" onClick={() => onExport(q, 'xlsx')}>
                          Excel
                        </button>
                        <button className="link-btn" onClick={() => onExport(q, 'pdf')}>
                          PDF
                        </button>
                        <button className="link-btn" onClick={() => onDuplicate(q)}>
                          新版本
                        </button>
                        <button className="link-btn danger" onClick={() => onDelete(q)}>
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
