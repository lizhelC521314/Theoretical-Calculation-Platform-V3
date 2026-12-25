import { useMemo, useState } from 'react';
import type { AppData, Quote } from '../types';
import { computeTotals, recalcItem } from '../types';
import { amountToChinese, fmtMoney, uid } from '../utils';

export function QuoteEditor({
  data,
  quote,
  onSave,
  onBack,
  onPreview,
  onExport,
  notify,
}: {
  data: AppData;
  quote: Quote;
  onSave: (q: Quote) => void;
  onBack: () => void;
  onPreview: (q: Quote) => void;
  onExport: (q: Quote, kind: 'xlsx' | 'pdf') => void;
  notify: (text: string, type?: 'ok' | 'error') => void;
}) {
  const [q, setQ] = useState<Quote>(quote);
  const [addProductId, setAddProductId] = useState(data.products[0]?.id ?? '');
  const [addPartId, setAddPartId] = useState('');
  const [addQty, setAddQty] = useState('1');

  const customer = data.customers.find((c) => c.id === q.customerId);
  const addParts = data.parts.filter((p) => p.productId === addProductId);
  const addPart = addParts.find((p) => p.id === addPartId) ?? addParts[0];
  const totals = useMemo(() => computeTotals(q.items), [q.items]);

  const patch = (p: Partial<Quote>) => setQ((prev) => ({ ...prev, ...p }));
  const patchItem = (id: string, p: Partial<(typeof q.items)[number]>) =>
    setQ((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.id === id ? recalcItem({ ...it, ...p }) : it)),
    }));

  const applyCustomer = (id: string) => {
    const c = data.customers.find((x) => x.id === id);
    if (!c) {
      patch({ customerId: '' });
      return;
    }
    setQ((prev) => ({
      ...prev,
      customerId: c.id,
      customerName: c.name,
      contact: c.contact,
      phone: c.phone,
      items: prev.items.map((it) => recalcItem({ ...it, markupRate: c.markupRate })),
    }));
  };

  const buildItem = (partId: string, qty: number) => {
    const p = data.parts.find((x) => x.id === partId);
    if (!p) return null;
    const product = data.products.find((x) => x.id === p.productId);
    return recalcItem({
      id: uid(),
      productId: p.productId,
      productName: product?.name ?? '',
      partId: p.id,
      partNo: p.partNo,
      partName: p.name,
      spec: p.spec,
      unit: p.unit,
      qty,
      standardCost: p.standardCost,
      markupRate: customer?.markupRate ?? 0,
      unitPrice: 0,
      amount: 0,
      remark: '',
    });
  };

  const addItem = () => {
    if (!addPart) {
      notify('请先选择要报价的零部件', 'error');
      return;
    }
    if (q.items.some((it) => it.partId === addPart.id)) {
      notify('该零件已在明细中，可直接修改数量', 'error');
      return;
    }
    const qty = Number(addQty);
    if (!Number.isFinite(qty) || qty <= 0) {
      notify('数量需大于 0', 'error');
      return;
    }
    const item = buildItem(addPart.id, qty);
    if (!item) return;
    setQ((prev) => ({ ...prev, items: [...prev.items, item] }));
    setAddQty('1');
  };

  const addAllParts = () => {
    const missing = addParts.filter((p) => !q.items.some((it) => it.partId === p.id));
    if (missing.length === 0) {
      notify('该产品的全部零件已在报价明细中', 'error');
      return;
    }
    const items = missing.map((p) => buildItem(p.id, 1)).filter((x): x is NonNullable<typeof x> => !!x);
    setQ((prev) => ({ ...prev, items: [...prev.items, ...items] }));
    notify(`已添加 ${items.length} 个零部件`);
  };

  const save = () => {
    if (!q.customerId) {
      notify('请选择客户', 'error');
      return;
    }
    if (!q.quoteNo.trim()) {
      notify('请填写报价单号', 'error');
      return;
    }
    if (!q.date) {
      notify('请选择报价日期', 'error');
      return;
    }
    if (!q.version.trim()) {
      notify('请填写版本号', 'error');
      return;
    }
    if (!q.quoter.trim()) {
      notify('请填写报价人', 'error');
      return;
    }
    if (q.items.length === 0) {
      notify('请至少添加一条零部件明细', 'error');
      return;
    }
    onSave({ ...q, customerName: q.customerName.trim(), quoteNo: q.quoteNo.trim(), version: q.version.trim() });
  };

  return (
    <div className="editor">
      <div className="editor-head">
        <div className="editor-head-left">
          <button className="btn-ghost sm" onClick={onBack}>
            ← 返回列表
          </button>
          <div className="editor-title">
            <b>{q.quoteNo || '新报价单'}</b>
            <span className="badge">{q.version || 'V1.0'}</span>
            <span className="editor-customer">{q.customerName || '未选择客户'}</span>
          </div>
        </div>
        <div className="editor-actions">
          <button className="btn-secondary sm" onClick={() => onPreview(q)}>
            预览
          </button>
          <button className="btn-secondary sm" onClick={() => onExport(q, 'xlsx')}>
            导出 Excel
          </button>
          <button className="btn-secondary sm" onClick={() => onExport(q, 'pdf')}>
            导出 PDF
          </button>
          <button className="btn-primary sm" onClick={save}>
            保存报价单
          </button>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <div className="card-title">基本信息</div>
          {customer && <span className="hint">客户加成比例 {fmtMoney(customer.markupRate)}%（切换客户将重算全部明细）</span>}
        </div>
        <div className="form-grid">
          <label>
            <span>客户名称 *</span>
            <select value={q.customerId} onChange={(e) => applyCustomer(e.target.value)}>
              <option value="">{data.customers.length ? '请选择客户' : '请先到「客户与加成」添加客户'}</option>
              {data.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}（加成 {fmtMoney(c.markupRate)}%）
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>联系人</span>
            <input value={q.contact} onChange={(e) => patch({ contact: e.target.value })} placeholder="客户联系人" />
          </label>
          <label>
            <span>联系电话</span>
            <input value={q.phone} onChange={(e) => patch({ phone: e.target.value })} placeholder="联系电话" />
          </label>
          <label>
            <span>报价单号 *</span>
            <input value={q.quoteNo} onChange={(e) => patch({ quoteNo: e.target.value })} />
          </label>
          <label>
            <span>报价人 *</span>
            <input value={q.quoter} onChange={(e) => patch({ quoter: e.target.value })} placeholder="报价人" />
          </label>
          <label>
            <span>审批人</span>
            <input value={q.approver} onChange={(e) => patch({ approver: e.target.value })} placeholder="审批人" />
          </label>
          <label>
            <span>报价日期 *</span>
            <input type="date" value={q.date} onChange={(e) => patch({ date: e.target.value })} />
          </label>
          <label>
            <span>版本 *</span>
            <input value={q.version} onChange={(e) => patch({ version: e.target.value })} placeholder="V1.0" />
          </label>
          <label>
            <span>有效期（天）</span>
            <input
              type="number"
              min={0}
              value={q.validDays}
              onChange={(e) => patch({ validDays: Number(e.target.value) || 0 })}
            />
          </label>
          <label>
            <span>币种</span>
            <select value={q.currency} onChange={(e) => patch({ currency: e.target.value })}>
              <option value="CNY">人民币（CNY）</option>
              <option value="USD">美元（USD）</option>
              <option value="EUR">欧元（EUR）</option>
            </select>
          </label>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-title">
            报价明细 <span className="count">{q.items.length}</span>
          </div>
          <span className="hint">标准成本为报价时快照，后续调整零件标准成本不会影响已保存的报价单</span>
        </div>

        <div className="add-bar">
          <select value={addProductId} onChange={(e) => { setAddProductId(e.target.value); setAddPartId(''); }}>
            <option value="">{data.products.length ? '选择产品' : '请先添加产品'}</option>
            {data.products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.code ? `（${p.code}）` : ''}
              </option>
            ))}
          </select>
          <select value={addPart?.id ?? ''} onChange={(e) => setAddPartId(e.target.value)}>
            <option value="">{addParts.length ? '选择零部件' : '该产品暂无零部件'}</option>
            {addParts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.partNo ? `${p.partNo} ` : ''}
                {p.name}
              </option>
            ))}
          </select>
          <input
            className="qty-input"
            type="number"
            min={0.01}
            step={1}
            value={addQty}
            onChange={(e) => setAddQty(e.target.value)}
            aria-label="数量"
          />
          <button className="btn-primary sm" onClick={addItem}>
            添加明细
          </button>
          <button className="btn-ghost sm" onClick={addAllParts} disabled={!addProductId}>
            添加该产品全部零件
          </button>
        </div>

        {q.items.length === 0 ? (
          <div className="empty small">
            <p>暂无报价明细</p>
            <span>选择产品与零部件后点击「添加明细」，系统将按客户加成比例自动计算单价</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table items-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>产品</th>
                  <th>零件号</th>
                  <th>零件名称</th>
                  <th>规格型号</th>
                  <th>单位</th>
                  <th className="num">数量</th>
                  <th className="num">标准成本</th>
                  <th className="num">加成比例</th>
                  <th className="num">单价</th>
                  <th className="num">金额</th>
                  <th>备注</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {q.items.map((it, idx) => (
                  <tr key={it.id}>
                    <td className="muted">{idx + 1}</td>
                    <td>{it.productName}</td>
                    <td className="mono">{it.partNo || '—'}</td>
                    <td>{it.partName}</td>
                    <td>{it.spec || '—'}</td>
                    <td>{it.unit || '—'}</td>
                    <td className="num">
                      <input
                        className="mini-input num"
                        type="number"
                        min={0}
                        step={1}
                        value={it.qty}
                        onChange={(e) => patchItem(it.id, { qty: Number(e.target.value) })}
                      />
                    </td>
                    <td className="num">¥ {fmtMoney(it.standardCost)}</td>
                    <td className="num">
                      <input
                        className="mini-input num"
                        type="number"
                        step={0.01}
                        value={it.markupRate}
                        onChange={(e) => patchItem(it.id, { markupRate: Number(e.target.value) })}
                      />
                      <span className="unit-suffix">%</span>
                    </td>
                    <td className="num strong">¥ {fmtMoney(it.unitPrice)}</td>
                    <td className="num strong">¥ {fmtMoney(it.amount)}</td>
                    <td>
                      <input
                        className="mini-input"
                        value={it.remark}
                        placeholder="—"
                        onChange={(e) => patchItem(it.id, { remark: e.target.value })}
                      />
                    </td>
                    <td className="ops">
                      <button
                        className="link-btn danger"
                        onClick={() => setQ((prev) => ({ ...prev, items: prev.items.filter((x) => x.id !== it.id) }))}
                      >
                        移除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="editor-summary">
          <div className="sum-line">
            <span>标准成本合计</span>
            <b>¥ {fmtMoney(totals.standardTotal)}</b>
          </div>
          <div className="sum-line">
            <span>加成金额</span>
            <b>¥ {fmtMoney(totals.markupTotal)}</b>
          </div>
          <div className="sum-line grand">
            <span>报价合计</span>
            <b>¥ {fmtMoney(totals.quoteTotal)}</b>
          </div>
          <div className="sum-chinese">大写：{amountToChinese(totals.quoteTotal)}</div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-title">备注</div>
        </div>
        <textarea
          className="remark-area"
          rows={3}
          value={q.remark}
          placeholder="付款方式、交期、含税说明等"
          onChange={(e) => patch({ remark: e.target.value })}
        />
      </section>
    </div>
  );
}
