import { useState } from 'react';
import { Modal } from '../components/Modal';
import type { AppData, Customer } from '../types';
import { fmtMoney, round2, uid } from '../utils';

interface CustomerForm {
  id?: string;
  name: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  markupRate: string;
  remark: string;
}

export function CustomersPage({
  data,
  onChange,
  notify,
}: {
  data: AppData;
  onChange: (d: AppData) => void;
  notify: (text: string, type?: 'ok' | 'error') => void;
}) {
  const [form, setForm] = useState<CustomerForm | null>(null);

  const open = (c?: Customer) => {
    setForm(
      c
        ? {
            id: c.id,
            name: c.name,
            contact: c.contact,
            phone: c.phone,
            email: c.email,
            address: c.address,
            markupRate: String(c.markupRate),
            remark: c.remark,
          }
        : { name: '', contact: '', phone: '', email: '', address: '', markupRate: '10', remark: '' },
    );
  };

  const save = () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      notify('请填写客户名称', 'error');
      return;
    }
    const rate = Number(form.markupRate);
    if (!Number.isFinite(rate) || rate < -100) {
      notify('加成比例需为不小于 -100 的数字', 'error');
      return;
    }
    if (form.id) {
      onChange({
        ...data,
        customers: data.customers.map((c) =>
          c.id === form.id
            ? {
                ...c,
                name,
                contact: form.contact.trim(),
                phone: form.phone.trim(),
                email: form.email.trim(),
                address: form.address.trim(),
                markupRate: round2(rate),
                remark: form.remark.trim(),
              }
            : c,
        ),
      });
      notify('客户已更新');
    } else {
      const customer: Customer = {
        id: uid(),
        name,
        contact: form.contact.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        markupRate: round2(rate),
        remark: form.remark.trim(),
        createdAt: new Date().toISOString(),
      };
      onChange({ ...data, customers: [...data.customers, customer] });
      notify('客户已添加');
    }
    setForm(null);
  };

  const remove = (c: Customer) => {
    if (!window.confirm(`确定删除客户「${c.name}」吗？\n已保存报价单中的客户信息快照不受影响。`)) return;
    onChange({ ...data, customers: data.customers.filter((x) => x.id !== c.id) });
    notify('客户已删除');
  };

  return (
    <div className="page">
      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">客户与加成比例</div>
            <div className="card-sub">新建报价单选择客户后，按此比例在零部件标准成本基础上加成</div>
          </div>
          <button className="btn-primary" onClick={() => open()}>
            + 新增客户
          </button>
        </div>

        {data.customers.length === 0 ? (
          <div className="empty">
            <p>还没有客户</p>
            <span>新增客户并设置加成比例，报价时即可一键带入</span>
            <button className="btn-primary" style={{ marginTop: 14 }} onClick={() => open()}>
              新增客户
            </button>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>客户名称</th>
                  <th>联系人</th>
                  <th>联系电话</th>
                  <th>邮箱</th>
                  <th>地址</th>
                  <th className="num">默认加成比例</th>
                  <th>备注</th>
                  <th className="ops">操作</th>
                </tr>
              </thead>
              <tbody>
                {data.customers.map((c) => (
                  <tr key={c.id}>
                    <td className="strong">{c.name}</td>
                    <td>{c.contact || '—'}</td>
                    <td className="mono">{c.phone || '—'}</td>
                    <td>{c.email || '—'}</td>
                    <td>{c.address || '—'}</td>
                    <td className="num">
                      <span className="rate-badge">{fmtMoney(c.markupRate)}%</span>
                    </td>
                    <td>{c.remark || '—'}</td>
                    <td className="ops">
                      <div className="row-actions">
                        <button className="link-btn" onClick={() => open(c)}>
                          编辑
                        </button>
                        <button className="link-btn danger" onClick={() => remove(c)}>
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

      {form && (
        <Modal
          title={form.id ? '编辑客户' : '新增客户'}
          width={620}
          onClose={() => setForm(null)}
          footer={
            <>
              <button className="btn-secondary sm" onClick={() => setForm(null)}>
                取消
              </button>
              <button className="btn-primary sm" onClick={save}>
                保存
              </button>
            </>
          }
        >
          <div className="form-grid two">
            <label>
              <span>客户名称 *</span>
              <input
                autoFocus
                value={form.name}
                placeholder="如：长安汽车"
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label>
              <span>联系人</span>
              <input
                value={form.contact}
                placeholder="如：张工"
                onChange={(e) => setForm({ ...form, contact: e.target.value })}
              />
            </label>
            <label>
              <span>联系电话</span>
              <input
                value={form.phone}
                placeholder="手机 / 座机"
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </label>
            <label>
              <span>邮箱</span>
              <input
                value={form.email}
                placeholder="name@example.com"
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </label>
            <label>
              <span>默认加成比例（%）*</span>
              <input
                type="number"
                step={0.01}
                value={form.markupRate}
                placeholder="10"
                onChange={(e) => setForm({ ...form, markupRate: e.target.value })}
              />
            </label>
            <label>
              <span>地址</span>
              <input
                value={form.address}
                placeholder="选填"
                onChange={(e) => setForm({ ...form, address: e.target.value })}
              />
            </label>
            <label className="span-2">
              <span>备注</span>
              <input
                value={form.remark}
                placeholder="选填"
                onChange={(e) => setForm({ ...form, remark: e.target.value })}
              />
            </label>
          </div>
        </Modal>
      )}
    </div>
  );
}
