const fs = require('node:fs');
const path = require('node:path');

/** 本地数据仓库：单机离线场景使用 JSON 文件，位于用户数据目录 */
let dataFile = '';
let cache = null;

function init(dir) {
  fs.mkdirSync(dir, { recursive: true });
  dataFile = path.join(dir, 'beste-quote-data.json');
  try {
    cache = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  } catch {
    cache = null;
  }
  if (!cache || typeof cache !== 'object') cache = {};
  if (!cache.settings || typeof cache.settings !== 'object') {
    cache.settings = {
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
  }
  for (const key of ['products', 'parts', 'customers', 'quotes']) {
    if (!Array.isArray(cache[key])) cache[key] = [];
  }
  persist();
}

function persist() {
  fs.writeFileSync(dataFile, JSON.stringify(cache, null, 2), 'utf8');
}

function getData() {
  return cache;
}

function setData(data) {
  if (!data || typeof data !== 'object') throw new Error('数据格式不正确');
  const next = {
    settings: data.settings && typeof data.settings === 'object' ? data.settings : cache.settings,
    products: Array.isArray(data.products) ? data.products : [],
    parts: Array.isArray(data.parts) ? data.parts : [],
    customers: Array.isArray(data.customers) ? data.customers : [],
    quotes: Array.isArray(data.quotes) ? data.quotes : [],
  };
  cache = next;
  persist();
  return cache;
}

module.exports = { init, persist, getData, setData, dataPath: () => dataFile };
