import type { Quote, Settings } from './types';
import { amountToChinese, escapeHtml, fmtMoney, fmtQty } from './utils';

/**
 * 生成报价单 A4 文档（预览与 PDF 导出共用同一份 HTML，保证所见即所得）。
 * logoDataUrl 为空时退回文字占位。
 */
export function buildQuoteHtml(quote: Quote, settings: Settings, logoDataUrl: string): string {
  const company = settings.companyName || 'BESTE';
  const totalChinese = amountToChinese(quote.items.reduce((s, it) => s + it.amount, 0));
  const rows = quote.items
    .map(
      (it, i) => `
      <tr>
        <td class="c">${i + 1}</td>
        <td>${escapeHtml(it.productName)}</td>
        <td>${escapeHtml(it.partNo)}</td>
        <td>${escapeHtml(it.partName)}</td>
        <td>${escapeHtml(it.spec)}</td>
        <td class="c">${escapeHtml(it.unit)}</td>
        <td class="r">${fmtQty(it.qty)}</td>
        <td class="r">${fmtMoney(it.standardCost)}</td>
        <td class="r">${fmtMoney(it.markupRate)}%</td>
        <td class="r">${fmtMoney(it.unitPrice)}</td>
        <td class="r">${fmtMoney(it.amount)}</td>
        <td>${escapeHtml(it.remark)}</td>
      </tr>`,
    )
    .join('');
  const emptyRow = `<tr><td colspan="12" class="empty">暂无报价明细</td></tr>`;
  const logo = logoDataUrl
    ? `<img class="logo" src="${logoDataUrl}" alt="${escapeHtml(company)} LOGO" />`
    : `<div class="logo-text">${escapeHtml(company)}</div>`;

  const standardTotal = quote.items.reduce((s, it) => s + it.standardCost * it.qty, 0);
  const quoteTotal = quote.items.reduce((s, it) => s + it.amount, 0);
  const markupTotal = quoteTotal - standardTotal;
  const validText = quote.validDays > 0 ? `自报价之日起 ${quote.validDays} 天内有效` : '长期有效';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(quote.quoteNo)} 报价单</title>
<style>
  @page { size: A4; margin: 0; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #1f2937;
    font-family: 'Microsoft YaHei', 'PingFang SC', 'Segoe UI', sans-serif;
    font-size: 10px;
    background: #fff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page { width: 210mm; min-height: 294mm; padding: 13mm 12mm 22mm; position: relative; }
  .head { display: flex; align-items: flex-end; justify-content: space-between; border-bottom: 2.5px solid #0b3b72; padding-bottom: 6px; }
  .logo { height: 46px; max-width: 175px; object-fit: contain; }
  .logo-text { font-size: 26px; font-weight: 800; color: #0b3b72; letter-spacing: 2px; }
  .head-right { text-align: right; }
  .head-right h1 { margin: 0; font-size: 25px; letter-spacing: 8px; color: #0b3b72; }
  .head-right .en { font-size: 8px; letter-spacing: 3px; color: #7b8ba1; margin-top: 1px; }
  .head-right .no { margin-top: 3px; font-size: 9.5px; color: #33475b; }
  .meta { display: grid; grid-template-columns: 1.2fr 1fr 1fr; border: 1px solid #c9d6e6; margin-top: 9px; }
  .meta .cell { display: flex; border-right: 1px solid #dbe4ef; border-bottom: 1px solid #dbe4ef; min-height: 22px; }
  .meta .cell:nth-child(3n) { border-right: none; }
  .meta .cell:nth-last-child(-n + 3) { border-bottom: none; }
  .meta .k { flex: 0 0 62px; background: #f2f6fb; color: #44566c; padding: 4px 6px; display: flex; align-items: center; }
  .meta .v { flex: 1; padding: 4px 6px; display: flex; align-items: center; font-weight: 600; color: #1f2937; word-break: break-all; }
  table.items { width: 100%; border-collapse: collapse; margin-top: 8px; table-layout: fixed; }
  table.items th { background: #0b3b72; color: #fff; font-weight: 600; padding: 5px 3px; border: 1px solid #0b3b72; font-size: 9px; }
  table.items td { border: 1px solid #c9d6e6; padding: 4px 3px; vertical-align: middle; word-break: break-all; }
  table.items tbody tr:nth-child(even) td { background: #f7fafd; }
  table.items .c { text-align: center; }
  table.items .r { text-align: right; white-space: nowrap; }
  .empty { text-align: center; color: #94a3b8; padding: 22px 0 !important; }
  .totals { display: flex; justify-content: flex-end; margin-top: 6px; }
  .totals .box { width: 58%; border: 1px solid #c9d6e6; border-top: none; }
  .totals .line { display: flex; justify-content: space-between; padding: 4px 8px; border-top: 1px solid #dbe4ef; }
  .totals .line .k { color: #44566c; }
  .totals .line .v { font-weight: 600; }
  .totals .grand { background: #eef3fa; color: #0b3b72; font-size: 12px; font-weight: 700; }
  .totals .grand .v { color: #0b3b72; }
  .chinese { margin-top: 5px; text-align: right; font-size: 9.5px; color: #33475b; }
  .note { margin-top: 10px; border: 1px solid #dbe4ef; background: #fafcfe; padding: 6px 8px; min-height: 38px; }
  .note .label { color: #64748b; margin-bottom: 2px; }
  .note .valid { margin-top: 4px; color: #64748b; }
  .signs { display: flex; gap: 10mm; margin-top: 20mm; }
  .signs .sign { flex: 1; font-size: 10px; color: #33475b; }
  .signs .line { margin-top: 26px; border-bottom: 1px solid #6b7c93; }
  .signs .label { margin-top: 4px; color: #64748b; }
  .foot { position: absolute; left: 12mm; right: 12mm; bottom: 9mm; padding-top: 5px; border-top: 1px solid #dbe4ef; display: flex; justify-content: space-between; color: #8a99ab; font-size: 8.5px; }
  @media screen {
    body { background: #eef1f5; }
    .page { margin: 0 auto; background: #fff; box-shadow: 0 6px 24px rgba(15, 35, 60, 0.18); }
  }
</style>
</head>
<body>
  <div class="page">
    <div class="head">
      <div>${logo}</div>
      <div class="head-right">
        <h1>报价单</h1>
        <div class="en">QUOTATION</div>
        <div class="no">单号：${escapeHtml(quote.quoteNo)}&nbsp;&nbsp;版本：${escapeHtml(quote.version)}</div>
      </div>
    </div>

    <div class="meta">
      <div class="cell"><div class="k">客户名称</div><div class="v">${escapeHtml(quote.customerName)}</div></div>
      <div class="cell"><div class="k">联系人</div><div class="v">${escapeHtml(quote.contact)}</div></div>
      <div class="cell"><div class="k">报价单号</div><div class="v">${escapeHtml(quote.quoteNo)}</div></div>
      <div class="cell"><div class="k">报价人</div><div class="v">${escapeHtml(quote.quoter)}</div></div>
      <div class="cell"><div class="k">审批人</div><div class="v">${escapeHtml(quote.approver)}</div></div>
      <div class="cell"><div class="k">日期</div><div class="v">${escapeHtml(quote.date)}</div></div>
      <div class="cell"><div class="k">版本</div><div class="v">${escapeHtml(quote.version)}</div></div>
      <div class="cell"><div class="k">币种</div><div class="v">${quote.currency === 'CNY' ? '人民币（CNY）' : escapeHtml(quote.currency)}</div></div>
      <div class="cell"><div class="k">联系电话</div><div class="v">${escapeHtml(quote.phone)}</div></div>
    </div>

    <table class="items">
      <colgroup>
        <col style="width:5%" /><col style="width:12%" /><col style="width:10%" /><col style="width:14%" />
        <col style="width:13%" /><col style="width:5%" /><col style="width:6%" /><col style="width:9%" />
        <col style="width:7%" /><col style="width:9%" /><col style="width:11%" /><col style="width:9%" />
      </colgroup>
      <thead>
        <tr>
          <th>序号</th><th>产品</th><th>零件号</th><th>零件名称</th><th>规格型号</th><th>单位</th>
          <th>数量</th><th>标准成本</th><th>加成</th><th>单价</th><th>金额</th><th>备注</th>
        </tr>
      </thead>
      <tbody>${rows || emptyRow}</tbody>
    </table>

    <div class="totals">
      <div class="box">
        <div class="line"><span class="k">标准成本合计</span><span class="v">${fmtMoney(standardTotal)}</span></div>
        <div class="line"><span class="k">加成金额</span><span class="v">${fmtMoney(markupTotal)}</span></div>
        <div class="line grand"><span class="k">报价合计（${quote.currency === 'CNY' ? '元' : escapeHtml(quote.currency)}）</span><span class="v">${fmtMoney(quoteTotal)}</span></div>
      </div>
    </div>
    <div class="chinese">${quote.currency === 'CNY' ? `大写：${totalChinese}` : `币种：${escapeHtml(quote.currency)}`}</div>

    <div class="note">
      <div class="label">备注</div>
      <div>${escapeHtml(quote.remark) || '—'}</div>
      <div class="valid">报价有效期：${validText}</div>
    </div>

    <div class="signs">
      <div class="sign"><div class="line"></div><div class="label">报价人：${escapeHtml(quote.quoter)}</div></div>
      <div class="sign"><div class="line"></div><div class="label">审批人：${escapeHtml(quote.approver)}</div></div>
      <div class="sign"><div class="line"></div><div class="label">客户确认（签字/盖章）：</div></div>
    </div>

    <div class="foot">
      <span>${escapeHtml(company)}${settings.address ? ' · ' + escapeHtml(settings.address) : ''}${settings.phone ? ' · ' + escapeHtml(settings.phone) : ''}${settings.email ? ' · ' + escapeHtml(settings.email) : ''}</span>
      <span>本报价单由 ${escapeHtml(company)} 报价系统生成</span>
    </div>
  </div>
</body>
</html>`;
}

/** 导出文件名：单号_客户_版本 */
export function quoteFileName(quote: Quote, ext: string): string {
  const safe = (s: string) => s.replace(/[\\/:*?"<>|]/g, '').trim();
  const name = [quote.quoteNo, safe(quote.customerName), quote.version].filter(Boolean).join('_');
  return `${name}.${ext}`;
}
