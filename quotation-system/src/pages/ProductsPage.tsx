import { useState } from 'react';
import { Modal } from '../components/Modal';
import type { AppData, Part, Product } from '../types';
import { fmtMoney, round2, uid } from '../utils';

interface ProductForm {
  id?: string;
  name: string;
  code: string;
  description: string;
}

interface PartForm {
  id?: string;
  partNo: string;
  name: string;
  spec: string;
  unit: string;
  standardCost: string;
  remark: string;
}

export function ProductsPage({
  data,
  onChange,
  notify,
}: {
  data: AppData;
  onChange: (d: AppData) => void;
  notify: (text: string, type?: 'ok' | 'error') => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [productForm, setProductForm] = useState<ProductForm | null>(null);
  const [partForm, setPartForm] = useState<PartForm | null>(null);
  const [costEdit, setCostEdit] = useState<{ id: string; value: string } | null>(null);

  const active: Product | null = data.products.find((p) => p.id === selectedId) ?? data.products[0] ?? null;
  const parts = active ? data.parts.filter((p) => p.productId === active.id) : [];

  const saveProduct = () => {
    if (!productForm) return;
    const name = productForm.name.trim();
    if (!name) {
      notify('请填写产品名称', 'error');
      return;
    }
    if (productForm.id) {
      onChange({
        ...data,
        products: data.products.map((p) =>
          p.id === productForm.id
            ? { ...p, name, code: productForm.code.trim(), description: productForm.description.trim() }
            : p,
        ),
      });
      notify('产品已更新');
    } else {
      const product: Product = {
        id: uid(),
        name,
        code: productForm.code.trim(),
        description: productForm.description.trim(),
        createdAt: new Date().toISOString(),
      };
      onChange({ ...data, products: [...data.products, product] });
      setSelectedId(product.id);
      notify('产品已添加');
    }
    setProductForm(null);
  };

  const removeProduct = (p: Product) => {
    const count = data.parts.filter((x) => x.productId === p.id).length;
    if (!window.confirm(`确定删除产品「${p.name}」${count ? `及其 ${count} 个零部件` : ''}吗？\n已保存报价单中的标准成本快照不受影响。`)) return;
    onChange({
      ...data,
      products: data.products.filter((x) => x.id !== p.id),
      parts: data.parts.filter((x) => x.productId !== p.id),
    });
    if (selectedId === p.id) setSelectedId(null);
    notify('产品已删除');
  };

  const openPart = (part?: Part) => {
    if (!active) return;
    setPartForm(
      part
        ? {
            id: part.id,
            partNo: part.partNo,
            name: part.name,
            spec: part.spec,
            unit: part.unit,
            standardCost: String(part.standardCost),
            remark: part.remark,
          }
        : { partNo: '', name: '', spec: '', unit: '件', standardCost: '', remark: '' },
    );
  };

  const savePart = () => {
    if (!partForm || !active) return;
    const name = partForm.name.trim();
    if (!name) {
      notify('请填写零部件名称', 'error');
      return;
    }
    const cost = Number(partForm.standardCost);
    if (!Number.isFinite(cost) || cost < 0) {
      notify('标准成本需为非负数字', 'error');
      return;
    }
    if (partForm.id) {
      onChange({
        ...data,
        parts: data.parts.map((p) =>
          p.id === partForm.id
            ? {
                ...p,
                partNo: partForm.partNo.trim(),
                name,
                spec: partForm.spec.trim(),
                unit: partForm.unit.trim(),
                standardCost: round2(cost),
                remark: partForm.remark.trim(),
                updatedAt: new Date().toISOString(),
              }
            : p,
        ),
      });
      notify('零部件已更新');
    } else {
      const part: Part = {
        id: uid(),
        productId: active.id,
        partNo: partForm.partNo.trim(),
        name,
        spec: partForm.spec.trim(),
        unit: partForm.unit.trim(),
        standardCost: round2(cost),
        remark: partForm.remark.trim(),
        updatedAt: new Date().toISOString(),
      };
      onChange({ ...data, parts: [...data.parts, part] });
      notify('零部件已添加');
    }
    setPartForm(null);
  };

  const removePart = (part: Part) => {
    if (!window.confirm(`确定删除零部件「${part.name}」吗？已保存报价单中的快照不受影响。`)) return;
    onChange({ ...data, parts: data.parts.filter((x) => x.id !== part.id) });
    notify('零部件已删除');
  };

  const commitCost = (part: Part) => {
    if (!costEdit || costEdit.id !== part.id) return;
    const v = Number(costEdit.value);
    setCostEdit(null);
    if (!Number.isFinite(v) || v < 0) {
      notify('标准成本需为非负数字', 'error');
      return;
    }
    if (round2(v) === part.standardCost) return;
    onChange({
      ...data,
      parts: data.parts.map((p) =>
        p.id === part.id ? { ...p, standardCost: round2(v), updatedAt: new Date().toISOString() } : p,
      ),
    });
    notify('标准成本已更新');
  };

  return (
    <div className="page products-page">
      <div className="card list-panel">
        <div className="card-head">
          <div className="card-title">产品</div>
          <button
            className="btn-primary sm"
            onClick={() => setProductForm({ name: '', code: '', description: '' })}
          >
            + 新增产品
          </button>
        </div>
        {data.products.length === 0 ? (
          <div className="empty small">
            <p>还没有产品</p>
            <span>新增产品后可为其维护零部件与标准成本</span>
          </div>
        ) : (
          <div className="product-list">
            {data.products.map((p) => {
              const count = data.parts.filter((x) => x.productId === p.id).length;
              return (
                <div
                  key={p.id}
                  className={`product-item${active?.id === p.id ? ' active' : ''}`}
                  onClick={() => setSelectedId(p.id)}
                >
                  <div className="pi-main">
                    <b>{p.name}</b>
                    <span>{p.code || '未填写产品代号'}</span>
                  </div>
                  <div className="pi-meta">
                    <span className="badge">{count} 个零部件</span>
                    <div className="pi-actions">
                      <button
                        className="link-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setProductForm({ id: p.id, name: p.name, code: p.code, description: p.description });
                        }}
                      >
                        编辑
                      </button>
                      <button
                        className="link-btn danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeProduct(p);
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="card detail-panel">
        <div className="card-head">
          <div>
            <div className="card-title">{active ? `${active.name} · 零部件` : '零部件'}</div>
            {active?.description && <div className="card-sub">{active.description}</div>}
          </div>
          <button className="btn-primary sm" disabled={!active} onClick={() => openPart()}>
            + 新增零部件
          </button>
        </div>

        {!active ? (
          <div className="empty">
            <p>请选择或新增产品</p>
            <span>零部件标准成本按产品维护，报价时自动带入</span>
          </div>
        ) : parts.length === 0 ? (
          <div className="empty">
            <p>该产品还没有零部件</p>
            <span>点击右上角「新增零部件」维护零件号、名称与标准成本</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>零件号</th>
                  <th>零部件名称</th>
                  <th>规格型号</th>
                  <th>单位</th>
                  <th className="num">标准成本（元）</th>
                  <th>备注</th>
                  <th className="ops">操作</th>
                </tr>
              </thead>
              <tbody>
                {parts.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">{p.partNo || '—'}</td>
                    <td className="strong">{p.name}</td>
                    <td>{p.spec || '—'}</td>
                    <td>{p.unit || '—'}</td>
                    <td className="num">
                      <div className="cost-cell">
                        <span className="yen">¥</span>
                        <input
                          className="mini-input num cost-input"
                          type="number"
                          min={0}
                          step={0.01}
                          value={costEdit?.id === p.id ? costEdit.value : p.standardCost}
                          onFocus={() => setCostEdit({ id: p.id, value: String(p.standardCost) })}
                          onChange={(e) => setCostEdit({ id: p.id, value: e.target.value })}
                          onBlur={() => commitCost(p)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                          }}
                        />
                      </div>
                    </td>
                    <td>{p.remark || '—'}</td>
                    <td className="ops">
                      <div className="row-actions">
                        <button className="link-btn" onClick={() => openPart(p)}>
                          编辑
                        </button>
                        <button className="link-btn danger" onClick={() => removePart(p)}>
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
        {parts.length > 0 && (
          <div className="panel-foot">
            合计标准成本：<b>¥ {fmtMoney(parts.reduce((s, p) => s + p.standardCost, 0))}</b>
            <span>· 标准成本可直接在表格中点击修改，失焦自动保存</span>
          </div>
        )}
      </div>

      {productForm && (
        <Modal
          title={productForm.id ? '编辑产品' : '新增产品'}
          onClose={() => setProductForm(null)}
          footer={
            <>
              <button className="btn-secondary sm" onClick={() => setProductForm(null)}>
                取消
              </button>
              <button className="btn-primary sm" onClick={saveProduct}>
                保存
              </button>
            </>
          }
        >
          <div className="form-stack">
            <label>
              <span>产品名称 *</span>
              <input
                autoFocus
                value={productForm.name}
                placeholder="如：空气滤清器总成"
                onChange={(e) => setProductForm({ ...productForm, name: e.target.value })}
              />
            </label>
            <label>
              <span>产品代号</span>
              <input
                value={productForm.code}
                placeholder="如：AF-2026"
                onChange={(e) => setProductForm({ ...productForm, code: e.target.value })}
              />
            </label>
            <label>
              <span>产品说明</span>
              <textarea
                rows={3}
                value={productForm.description}
                placeholder="选填"
                onChange={(e) => setProductForm({ ...productForm, description: e.target.value })}
              />
            </label>
          </div>
        </Modal>
      )}

      {partForm && active && (
        <Modal
          title={partForm.id ? '编辑零部件' : `新增零部件 · ${active.name}`}
          onClose={() => setPartForm(null)}
          footer={
            <>
              <button className="btn-secondary sm" onClick={() => setPartForm(null)}>
                取消
              </button>
              <button className="btn-primary sm" onClick={savePart}>
                保存
              </button>
            </>
          }
        >
          <div className="form-grid two">
            <label>
              <span>零件号</span>
              <input
                value={partForm.partNo}
                placeholder="如：AF-001"
                onChange={(e) => setPartForm({ ...partForm, partNo: e.target.value })}
              />
            </label>
            <label>
              <span>零部件名称 *</span>
              <input
                autoFocus
                value={partForm.name}
                placeholder="如：滤芯"
                onChange={(e) => setPartForm({ ...partForm, name: e.target.value })}
              />
            </label>
            <label>
              <span>规格型号</span>
              <input
                value={partForm.spec}
                placeholder="如：Φ220×150"
                onChange={(e) => setPartForm({ ...partForm, spec: e.target.value })}
              />
            </label>
            <label>
              <span>单位</span>
              <input
                value={partForm.unit}
                placeholder="件"
                onChange={(e) => setPartForm({ ...partForm, unit: e.target.value })}
              />
            </label>
            <label>
              <span>标准成本（元）*</span>
              <input
                type="number"
                min={0}
                step={0.01}
                value={partForm.standardCost}
                placeholder="0.00"
                onChange={(e) => setPartForm({ ...partForm, standardCost: e.target.value })}
              />
            </label>
            <label>
              <span>备注</span>
              <input
                value={partForm.remark}
                placeholder="选填"
                onChange={(e) => setPartForm({ ...partForm, remark: e.target.value })}
              />
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}
