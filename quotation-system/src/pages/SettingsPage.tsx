import { useEffect, useState } from 'react';
import { api, isDesktop } from '../api';
import { BRAND } from '../branding';
import type { AppData, Settings } from '../types';

export function SettingsPage({
  data,
  onChange,
  notify,
}: {
  data: AppData;
  onChange: (d: AppData) => void;
  notify: (text: string, type?: 'ok' | 'error') => void;
}) {
  const [form, setForm] = useState<Settings>({ ...data.settings });
  const [info, setInfo] = useState<{ version: string; dataDir: string } | null>(null);

  useEffect(() => {
    api.app.info().then(setInfo).catch(() => setInfo(null));
  }, []);

  const patch = (p: Partial<Settings>) => setForm((prev) => ({ ...prev, ...p }));

  const save = () => {
    if (!form.companyName.trim()) {
      notify('请填写公司名称', 'error');
      return;
    }
    if (!form.quotePrefix.trim()) {
      notify('请填写报价单号前缀', 'error');
      return;
    }
    onChange({
      ...data,
      settings: {
        ...form,
        companyName: form.companyName.trim(),
        quotePrefix: form.quotePrefix.trim().toUpperCase(),
        defaultQuoter: form.defaultQuoter.trim(),
        defaultApprover: form.defaultApprover.trim(),
        defaultValidDays: Number(form.defaultValidDays) || 0,
        address: form.address.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
      },
    });
    notify('设置已保存');
  };

  return (
    <div className="page settings-page">
      <section className="card">
        <div className="card-head">
          <div>
            <div className="card-title">公司信息与默认参数</div>
            <div className="card-sub">用于报价单抬头、单号规则与默认填写项</div>
          </div>
          <button className="btn-primary" onClick={save}>
            保存设置
          </button>
        </div>
        <div className="form-grid">
          <label>
            <span>公司名称 *</span>
            <input value={form.companyName} onChange={(e) => patch({ companyName: e.target.value })} />
          </label>
          <label>
            <span>报价单号前缀 *</span>
            <input
              value={form.quotePrefix}
              maxLength={6}
              onChange={(e) => patch({ quotePrefix: e.target.value })}
              placeholder="BJ"
            />
          </label>
          <label>
            <span>默认报价人</span>
            <input
              value={form.defaultQuoter}
              onChange={(e) => patch({ defaultQuoter: e.target.value })}
              placeholder="新建报价单时自动填入"
            />
          </label>
          <label>
            <span>默认审批人</span>
            <input
              value={form.defaultApprover}
              onChange={(e) => patch({ defaultApprover: e.target.value })}
              placeholder="新建报价单时自动填入"
            />
          </label>
          <label>
            <span>默认有效期（天）</span>
            <input
              type="number"
              min={0}
              value={form.defaultValidDays}
              onChange={(e) => patch({ defaultValidDays: Number(e.target.value) || 0 })}
            />
          </label>
          <label>
            <span>默认币种</span>
            <select value={form.currency} onChange={(e) => patch({ currency: e.target.value })}>
              <option value="CNY">人民币（CNY）</option>
              <option value="USD">美元（USD）</option>
              <option value="EUR">欧元（EUR）</option>
            </select>
          </label>
          <label>
            <span>公司电话</span>
            <input value={form.phone} onChange={(e) => patch({ phone: e.target.value })} placeholder="选填" />
          </label>
          <label>
            <span>公司邮箱</span>
            <input value={form.email} onChange={(e) => patch({ email: e.target.value })} placeholder="选填" />
          </label>
          <label className="span-2">
            <span>公司地址</span>
            <input value={form.address} onChange={(e) => patch({ address: e.target.value })} placeholder="选填" />
          </label>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <div className="card-title">使用流程</div>
        </div>
        <ol className="steps">
          <li>
            在 <b>产品与零部件</b> 中建立产品，并为每个零部件维护标准成本（支持表格内直接修改）。
          </li>
          <li>
            在 <b>客户与加成</b> 中为不同客户设置默认加成比例。
          </li>
          <li>
            在 <b>报价单</b> 中选择客户、添加零部件与数量，系统自动按加成比例计算单价与合计。
          </li>
          <li>保存后可预览，并导出 Excel / PDF 报价单（含 LOGO、客户、联系人、报价人、审批人、单号、日期与版本）。</li>
        </ol>
      </section>

      <section className="card about-card">
        <div className="card-head">
          <div className="card-title">关于</div>
        </div>
        <div className="about-grid">
          <div>
            <span>产品</span>
            <b>{BRAND.productName}</b>
          </div>
          <div>
            <span>版本</span>
            <b>v{info?.version || BRAND.version}</b>
          </div>
          <div>
            <span>构建时间</span>
            <b>{__BUILD_TIME__.slice(0, 19).replace('T', ' ')}</b>
          </div>
          <div>
            <span>运行模式</span>
            <b>{isDesktop ? '桌面版' : '浏览器调试'}</b>
          </div>
          <div className="span-2">
            <span>数据保存位置</span>
            <b className="mono">{info?.dataDir || '—'}</b>
          </div>
        </div>
      </section>
    </div>
  );
}
