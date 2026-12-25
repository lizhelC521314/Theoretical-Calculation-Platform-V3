/** 报价系统数据模型与计算规则 */

export interface Product {
  id: string;
  code: string;
  name: string;
  description: string;
  createdAt: string;
}

export interface Part {
  id: string;
  productId: string;
  partNo: string;
  name: string;
  spec: string;
  unit: string;
  /** 标准成本（元） */
  standardCost: number;
  remark: string;
  updatedAt: string;
}

export interface Customer {
  id: string;
  name: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  /** 默认加成比例（%），报价时按此比例在标准成本上加成 */
  markupRate: number;
  remark: string;
  createdAt: string;
}

export interface QuoteItem {
  id: string;
  productId: string;
  productName: string;
  partId: string;
  partNo: string;
  partName: string;
  spec: string;
  unit: string;
  qty: number;
  /** 单价快照：报价时的标准成本 */
  standardCost: number;
  /** 加成比例（%） */
  markupRate: number;
  /** 含加成单价 */
  unitPrice: number;
  /** 金额 = 单价 × 数量 */
  amount: number;
  remark: string;
}

export interface Quote {
  id: string;
  quoteNo: string;
  version: string;
  customerId: string;
  customerName: string;
  contact: string;
  phone: string;
  quoter: string;
  approver: string;
  /** 报价日期 YYYY-MM-DD */
  date: string;
  validDays: number;
  currency: string;
  items: QuoteItem[];
  remark: string;
  createdAt: string;
  updatedAt: string;
}

export interface Settings {
  companyName: string;
  quotePrefix: string;
  defaultQuoter: string;
  defaultApprover: string;
  defaultValidDays: number;
  currency: string;
  address: string;
  phone: string;
  email: string;
}

export interface AppData {
  settings: Settings;
  products: Product[];
  parts: Part[];
  customers: Customer[];
  quotes: Quote[];
}

export const DEFAULT_SETTINGS: Settings = {
  companyName: 'BESTE',
  quotePrefix: 'BJ',
  defaultQuoter: '',
  defaultApprover: '',
  defaultValidDays: 30,
  currency: 'CNY',
  address: '',
  phone: '',
  email: '',
};

export const emptyData = (): AppData => ({
  settings: { ...DEFAULT_SETTINGS },
  products: [],
  parts: [],
  customers: [],
  quotes: [],
});

/** 按数量、加成比例重算含税单价与金额（保留 2 位小数） */
export function recalcItem(item: QuoteItem): QuoteItem {
  const qty = Number.isFinite(item.qty) && item.qty > 0 ? item.qty : 0;
  const cost = Number.isFinite(item.standardCost) ? item.standardCost : 0;
  const rate = Number.isFinite(item.markupRate) ? item.markupRate : 0;
  const unitPrice = Math.round(cost * (1 + rate / 100) * 100) / 100;
  const amount = Math.round(unitPrice * qty * 100) / 100;
  return { ...item, qty, standardCost: cost, markupRate: rate, unitPrice, amount };
}

export interface QuoteTotals {
  standardTotal: number;
  markupTotal: number;
  quoteTotal: number;
  quantity: number;
}

export function computeTotals(items: QuoteItem[]): QuoteTotals {
  let standardTotal = 0;
  let quoteTotal = 0;
  let quantity = 0;
  for (const it of items) {
    standardTotal += it.standardCost * it.qty;
    quoteTotal += it.amount;
    quantity += it.qty;
  }
  standardTotal = Math.round(standardTotal * 100) / 100;
  quoteTotal = Math.round(quoteTotal * 100) / 100;
  return {
    standardTotal,
    quoteTotal,
    markupTotal: Math.round((quoteTotal - standardTotal) * 100) / 100,
    quantity,
  };
}

/** 生成报价单号：前缀-日期-三位流水，同一天内自动递增 */
export function nextQuoteNo(quotes: Quote[], prefix: string, date: string): string {
  const day = date.replaceAll('-', '');
  const head = `${prefix || 'BJ'}-${day}-`;
  let max = 0;
  for (const q of quotes) {
    if (q.quoteNo.startsWith(head)) {
      const n = Number(q.quoteNo.slice(head.length));
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return `${head}${String(max + 1).padStart(3, '0')}`;
}

/** V1.0 → V1.1，V1.9 → V1.10 */
export function bumpVersion(version: string): string {
  const m = /^(.*?)(\d+)(\D*)$/.exec(version.trim());
  if (!m) return `${version.trim() || 'V1.0'}（新版本）`;
  return `${m[1]}${Number(m[2]) + 1}${m[3]}`;
}
