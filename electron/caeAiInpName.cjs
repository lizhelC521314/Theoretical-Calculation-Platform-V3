/**
 * CAE_AI 报告标题规则：与独立 CAE-AI 启动器（cae_ai_gui.ps1）完全一致。
 *
 * INP 命名规范：客户_项目代号_产品_自由(约束)模态_V1.0_20261126.inp
 *   - 只有识别出版本号 / 日期 / 模态类型之一，才从文件名解析客户、项目代号与产品，避免误判任意文件名；
 *   - 界面（报告信息区）有值用界面值，留空字段回退文件名解析值；
 *   - 标题 = 客户+项目+产品+模态类型+「分析报告」（去空格）；项目为空时回退「INP 文件名 模态分析报告」；
 *   - 报告文件名 = 标题-版本-日期（版本、日期有才拼接），非法字符替换为下划线、去空格。
 *
 * 本模块不依赖 electron，主进程与单元测试可直接 require。
 */

/** 去掉首尾的空格与分隔符（对应 PowerShell Trim(' ', '-', '_')） */
function trimSep(s) {
  return String(s || '').replace(/^[\s\-_]+|[\s\-_]+$/g, '');
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 取 INP 文件名（不含扩展名），兼容 / 与 \ 路径 */
function inpStem(filePath) {
  const base = String(filePath || '').split(/[\\/]/).pop() || '';
  return base.replace(/\.inp$/i, '');
}

/**
 * 从 INP 文件名解析 客户 / 项目代号 / 产品 / 版本 / 日期 / 模态类型。
 * 与 Parse-InpName 逐条对应。
 */
function parseInpName(filePath) {
  const stem = inpStem(filePath);
  const info = { stem, customer: '', project: '', product: '', mode: '', version: '', date: '' };

  const vm = stem.match(/[Vv](\d+(?:\.\d+)+)/);
  if (vm) info.version = 'V' + vm[1];
  const dm = stem.match(/(20\d{2})[-_]?(\d{2})[-_]?(\d{2})/);
  if (dm) info.date = `${dm[1]}-${dm[2]}-${dm[3]}`;
  if (/约束/.test(stem)) info.mode = 'constrained';
  else if (/自由/.test(stem)) info.mode = 'free';

  // 只有识别出版本号/日期/模态类型之一，才继续解析客户、项目代号与产品
  if (!(info.version || info.date || info.mode)) return info;

  // 去掉版本号与日期，剩下「客户 + 项目代号 + 产品 [+ 模态]」
  let body = stem;
  if (info.version) {
    body = body.replace(new RegExp('[Vv]' + escapeRegExp(info.version.substring(1)), 'g'), '');
  }
  body = body.replace(/20\d{2}[-_]?\d{2}[-_]?\d{2}/g, '');
  body = trimSep(body);

  // 截掉模态关键字，前面即客户+项目代号+产品（兼容无分隔符命名）
  let prefix = body;
  for (const kw of ['约束模态', '自由模态', '模态']) {
    const i = prefix.indexOf(kw);
    if (i >= 0) {
      prefix = prefix.substring(0, i);
      break;
    }
  }
  prefix = trimSep(prefix);

  // 客户：开头连续中文；项目代号：其后的字母/数字；产品：剩余部分
  let rest = prefix;
  const mCus = prefix.match(/^[\u4e00-\u9fa5]+/);
  if (mCus) {
    info.customer = mCus[0];
    rest = trimSep(prefix.substring(mCus[0].length));
  }
  const mCode = rest.match(/^[0-9A-Za-z][0-9A-Za-z\-_]*/);
  if (mCode) {
    info.project = mCode[0].replace(/[-_]+$/, '');
    rest = trimSep(rest.substring(mCode[0].length));
  }
  info.product = trimSep(rest);

  // 客户/项目都没识别出来时，退化为按分隔符拆分
  if (!info.customer && !info.project) {
    const parts = body.split(/[_ ]+/).filter((p) => p && p !== '-');
    if (parts.length >= 1) info.project = parts[0];
  }
  return info;
}

/**
 * 报告标题：手填标题优先；项目为空 →「INP 文件名 模态分析报告」；
 * 否则 客户+项目+产品+模态类型+「分析报告」（去空格）。
 */
function buildReportTitle(input) {
  const p = input || {};
  const explicit = String(p.title || '').replace(/\s+/g, '');
  if (explicit) return explicit;
  const project = String(p.project || '').trim();
  if (!project) return `${inpStem(p.inp)} 模态分析报告`;
  const modeText = p.analysisType === 'constrained' ? '约束模态' : '自由模态';
  return `${[
    String(p.customer || '').trim(),
    project,
    String(p.product || '').trim(),
    modeText,
  ]
    .filter(Boolean)
    .join('')}分析报告`;
}

/** 报告文件名（不含扩展名）：标题-版本-日期，非法字符转下划线、去空格 */
function reportFileBase(title, version, date) {
  let base = String(title || '');
  if (version) base += '-' + version;
  if (date) base += '-' + date;
  return base.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '');
}

/** 只保留 ASCII 字母/数字/点/横线/下划线（对应启动器 Safe-Ascii） */
function safeAscii(text) {
  return String(text || '')
    .replace(/[^0-9A-Za-z._-]/g, '')
    .replace(/\s+/g, '');
}

/** INP 文件名转作业名（对应启动器 Safe-JobName）：非字母数字转下划线，必要时补 JOB_ 前缀 */
function safeJobName(filePath) {
  let safe = inpStem(filePath).replace(/[^0-9A-Za-z_-]/g, '_');
  if (!safe) safe = 'MODAL';
  if (!/^[A-Za-z]/.test(safe)) safe = 'JOB_' + safe;
  if (safe.length > 60) safe = safe.slice(0, 60);
  return safe;
}

/**
 * 作业名（ODB / 云图 / 报告同名基名）= 项目代号-版本号-日期（纯 ASCII），
 * 三者都为空时回退 INP 文件名。与启动器 Build-Job 一致。
 */
function buildJobName(input) {
  const p = input || {};
  const parts = [safeAscii(p.project), safeAscii(p.version), safeAscii(p.date)].filter(Boolean);
  let base = parts.join('-');
  if (!base) base = safeJobName(p.inp);
  let name = base.replace(/[^0-9A-Za-z_-]/g, '_');
  if (!/^[A-Za-z]/.test(name)) name = 'JOB_' + name;
  if (name.length > 60) name = name.slice(0, 60);
  return name;
}

module.exports = { parseInpName, buildReportTitle, reportFileBase, inpStem, safeAscii, safeJobName, buildJobName };
