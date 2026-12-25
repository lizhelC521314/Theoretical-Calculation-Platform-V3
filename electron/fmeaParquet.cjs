/**
 * FMEA库 Parquet 存储
 *
 * 一张知识卡片 = 一个单行 Parquet 文件，文件名即编号（FM-2026-001.parquet）。
 * 列定义与 src/report/fmea.ts 的 FmeaRecord 一一对应，
 * 读取时还原为 FmeaRecord JSON 交给渲染进程。
 */
const fs = require('fs');
const path = require('path');
const { ParquetSchema, ParquetWriter, ParquetReader } = require('parquetjs-lite');

const fmeaSchema = new ParquetSchema({
  schema: { type: 'UTF8' },
  id: { type: 'UTF8' },
  system: { type: 'UTF8', optional: true }, // 系统 / 子系统
  machine: { type: 'UTF8', optional: true }, // 机种名称
  part: { type: 'UTF8', optional: true }, // 部件名称
  productCategory: { type: 'UTF8', optional: true }, // 产品大类（A~J）
  productSubCategory: { type: 'UTF8', optional: true }, // 产品小类（A01）
  material: { type: 'UTF8', optional: true }, // 本体使用材料
  failureMode: { type: 'UTF8' }, // 潜在的失效模式
  failureCode: { type: 'UTF8', optional: true }, // 失效模式编码（F01~F18）
  failureModeImage: { type: 'UTF8', optional: true }, // 失效模式图片（标记）
  failureEffect: { type: 'UTF8', optional: true }, // 潜在的失效后果
  failureCause: { type: 'UTF8', optional: true }, // 潜在的失效起因 / 机理
  failureCategory: { type: 'UTF8', optional: true }, // 失效分类
  causeCategory: { type: 'UTF8', optional: true }, // 原因分类
  causeCode: { type: 'UTF8', optional: true }, // 原因编码（D/M/P/Mf）
  apLevel: { type: 'UTF8', optional: true }, // AIAG-VDA AP（H/M/L）
  rpn: { type: 'INT32', optional: true }, // RPN 仅作参考
  failureModeMaster: { type: 'UTF8', optional: true }, // 失效模式主词
  failureCauseMaster: { type: 'UTF8', optional: true }, // 失效原因主词
  failureEffectMaster: { type: 'UTF8', optional: true }, // 失效后果主词
  riskLevel: { type: 'UTF8', optional: true }, // 风险等级
  severity: { type: 'UTF8', optional: true }, // S
  occurrence: { type: 'UTF8', optional: true }, // O
  detection: { type: 'UTF8', optional: true }, // D
  severityBefore: { type: 'UTF8', optional: true }, // 措施前 S
  occurrenceBefore: { type: 'UTF8', optional: true }, // 措施前 O
  detectionBefore: { type: 'UTF8', optional: true }, // 措施前 D
  action: { type: 'UTF8' }, // 建议的措施
  measureActual: { type: 'UTF8', optional: true }, // 实际采取的措施
  measureType: { type: 'UTF8', optional: true }, // 措施类型
  status: { type: 'UTF8', optional: true }, // draft / review / published / archived
  statusHistory: { type: 'UTF8', optional: true }, // JSON 数组字符串
  verificationStatus: { type: 'UTF8', optional: true }, // 验证状态
  designGuide: { type: 'UTF8', optional: true }, // 设计规避
  conclusion: { type: 'UTF8', optional: true }, // 一句话结论
  keywords: { type: 'UTF8', optional: true }, // 关键词 / 同义词
  actionImage: { type: 'UTF8', optional: true }, // 措施对策图片（标记）
  remark: { type: 'UTF8', optional: true },
  owner: { type: 'UTF8', optional: true },
  recordDate: { type: 'UTF8', optional: true },
  sourceSheet: { type: 'UTF8', optional: true },
  citationLog: { type: 'UTF8', optional: true }, // 引用记录（JSON 字符串）
  createdAt: { type: 'UTF8' },
  updatedAt: { type: 'UTF8' },
  createdBy: { type: 'UTF8' },
  createdByDisplay: { type: 'UTF8' },
  updatedBy: { type: 'UTF8' },
  revision: { type: 'INT32' },
  useCount: { type: 'INT32', optional: true },
  // ---- P0 新增列：追加在旧列之后，旧文件读取时缺列按默认值补齐（不做物理迁移） ----
  layer: { type: 'UTF8', optional: true }, // 分层：基础层/家族层/项目层/案例层
  entryType: { type: 'UTF8', optional: true }, // 条目类型：DFMEA/PFMEA/FMEA-MSR/FMECA/案例/模板/标准
  methodVersion: { type: 'UTF8', optional: true }, // 方法版本
  confidentiality: { type: 'UTF8', optional: true }, // 密级
  scope: { type: 'UTF8', optional: true }, // 适用范围
  family: { type: 'UTF8', optional: true }, // 产品 / 工艺族
  linkedProject: { type: 'UTF8', optional: true }, // 关联项目 / 型号 / 产线
  stage: { type: 'UTF8', optional: true }, // 阶段
  preparedBy: { type: 'UTF8', optional: true }, // 编制
  reviewedBy: { type: 'UTF8', optional: true }, // 审核
  approvedBy: { type: 'UTF8', optional: true }, // 批准
  approvedAt: { type: 'UTF8', optional: true }, // 批准日期
  reviewDueAt: { type: 'UTF8', optional: true }, // 下次复审日期
  sourceRef: { type: 'UTF8', optional: true }, // 来源
  attachment: { type: 'UTF8', optional: true }, // 附件
  actionNo: { type: 'UTF8', optional: true }, // 措施编号
  actionCategory: { type: 'UTF8', optional: true }, // 措施类别：预防/探测
  actionPlanDate: { type: 'UTF8', optional: true }, // 计划完成日期
  actionDoneDate: { type: 'UTF8', optional: true }, // 实际完成日期
  actionCloseDate: { type: 'UTF8', optional: true }, // 关闭日期
  actionStatus: { type: 'UTF8', optional: true }, // 措施状态
  actionVerifyMethod: { type: 'UTF8', optional: true }, // 验证方法
  actionVerifyResult: { type: 'UTF8', optional: true }, // 验证结果
  // ---- P1 新增列：追加在旧列之后，旧文件读取时缺列按默认值补齐（不做物理迁移） ----
  version: { type: 'UTF8', optional: true }, // 语义版本 Vx.y（旧记录由渲染进程按 revision 推导）
  supersededBy: { type: 'UTF8', optional: true }, // 作废时的替代条目编码
  changesJson: { type: 'UTF8', optional: true }, // 变更单（JSON 数组字符串，旧文件缺列返回空数组）
  auditJson: { type: 'UTF8', optional: true }, // 审计日志（JSON 数组字符串，旧文件缺列返回空数组）
  // ---- P2 新增列：复用关系（追加在旧列之后，旧文件缺列返回空数组） ----
  reuseJson: { type: 'UTF8', optional: true }, // 复用关系（JSON 数组字符串）
  // ---- P2 新增列：导入映射补齐字段（追加在末尾，旧文件缺列回退空串） ----
  title: { type: 'UTF8', optional: true }, // 条目名称 / 标题
  legacyCode: { type: 'UTF8', optional: true }, // 历史编码 / 旧编码（仅追溯）
  preventionControl: { type: 'UTF8', optional: true }, // 预防控制
  detectionControl: { type: 'UTF8', optional: true }, // 探测控制
  rationale: { type: 'UTF8', optional: true }, // 评分依据 / S-O-D 判定依据
  reviewCycleDays: { type: 'UTF8', optional: true }, // 复审周期（天）
  lastReviewAt: { type: 'UTF8', optional: true }, // 上次复审日期
  // ---- P2 新增列：源编码（追加在末尾，旧文件缺列回退空串） ----
  sourceCode: { type: 'UTF8', optional: true }, // 源编码 / 外部编码（导入表「编码」列）
  // ---- 失效链归组（追加在末尾，旧文件缺列回退空串） ----
  chainNo: { type: 'UTF8', optional: true }, // 失效链号（同一条目内 1..n）
  groupId: { type: 'UTF8', optional: true }, // 归组键（同一源条目多条失效链共用）
  // ---- 审核 / 批准两级签核（追加在末尾，旧文件缺列返回空数组） ----
  signoffJson: { type: 'UTF8', optional: true }, // 签核记录（JSON 数组字符串）
  // ---- 证据附件（追加在末尾，旧文件缺列返回空数组） ----
  attachmentJson: { type: 'UTF8', optional: true }, // 附件索引（JSON 数组字符串）
});

function str(value) {
  return value === null || value === undefined ? '' : String(value);
}

function rowFromRecord(record) {
  return {
    schema: str(record.schema),
    id: str(record.id),
    system: str(record.system),
    machine: str(record.machine),
    part: str(record.part),
    productCategory: str(record.productCategory),
    productSubCategory: str(record.productSubCategory),
    material: str(record.material),
    failureMode: str(record.failureMode),
    failureCode: str(record.failureCode),
    failureModeImage: str(record.failureModeImage),
    failureEffect: str(record.failureEffect),
    failureCause: str(record.failureCause),
    failureCategory: str(record.failureCategory),
    causeCategory: str(record.causeCategory),
    causeCode: str(record.causeCode),
    apLevel: str(record.apLevel),
    rpn: record.rpn == null ? null : Number(record.rpn),
    failureModeMaster: str(record.failureModeMaster),
    failureCauseMaster: str(record.failureCauseMaster),
    failureEffectMaster: str(record.failureEffectMaster),
    riskLevel: str(record.riskLevel),
    severity: str(record.severity),
    occurrence: str(record.occurrence),
    detection: str(record.detection),
    severityBefore: str(record.severityBefore),
    occurrenceBefore: str(record.occurrenceBefore),
    detectionBefore: str(record.detectionBefore),
    action: str(record.action),
    measureActual: str(record.measureActual),
    measureType: str(record.measureType),
    status: str(record.status),
    statusHistory: record.statusHistory?.length ? JSON.stringify(record.statusHistory) : '',
    verificationStatus: str(record.verificationStatus),
    designGuide: str(record.designGuide),
    conclusion: str(record.conclusion),
    keywords: str(record.keywords),
    actionImage: str(record.actionImage),
    remark: str(record.remark),
    owner: str(record.owner),
    recordDate: str(record.recordDate),
    sourceSheet: str(record.sourceSheet),
    citationLog: Array.isArray(record.citations) ? JSON.stringify(record.citations) : '[]',
    createdAt: str(record.createdAt),
    updatedAt: str(record.updatedAt),
    createdBy: str(record.createdBy),
    createdByDisplay: str(record.createdByDisplay),
    updatedBy: str(record.updatedBy),
    revision: Number(record.revision) > 0 ? Number(record.revision) : 1,
    useCount: Number(record.useCount) > 0 ? Number(record.useCount) : 0,
    layer: str(record.layer),
    entryType: str(record.entryType),
    methodVersion: str(record.methodVersion),
    confidentiality: str(record.confidentiality),
    scope: str(record.scope),
    family: str(record.family),
    linkedProject: str(record.linkedProject),
    stage: str(record.stage),
    preparedBy: str(record.preparedBy),
    reviewedBy: str(record.reviewedBy),
    approvedBy: str(record.approvedBy),
    approvedAt: str(record.approvedAt),
    reviewDueAt: str(record.reviewDueAt),
    sourceRef: str(record.sourceRef),
    attachment: str(record.attachment),
    actionNo: str(record.actionNo),
    actionCategory: str(record.actionCategory),
    actionPlanDate: str(record.actionPlanDate),
    actionDoneDate: str(record.actionDoneDate),
    actionCloseDate: str(record.actionCloseDate),
    actionStatus: str(record.actionStatus),
    actionVerifyMethod: str(record.actionVerifyMethod),
    actionVerifyResult: str(record.actionVerifyResult),
    version: str(record.version),
    supersededBy: str(record.supersededBy),
    changesJson: Array.isArray(record.changes) ? JSON.stringify(record.changes) : '[]',
    auditJson: Array.isArray(record.auditLog) ? JSON.stringify(record.auditLog) : '[]',
    reuseJson: Array.isArray(record.reuseLinks) ? JSON.stringify(record.reuseLinks) : '[]',
    title: str(record.title),
    legacyCode: str(record.legacyCode),
    preventionControl: str(record.preventionControl),
    detectionControl: str(record.detectionControl),
    rationale: str(record.rationale),
    reviewCycleDays: str(record.reviewCycleDays),
    lastReviewAt: str(record.lastReviewAt),
    sourceCode: str(record.sourceCode),
    chainNo: str(record.chainNo),
    groupId: str(record.groupId),
    signoffJson: Array.isArray(record.signoffs) ? JSON.stringify(record.signoffs) : '[]',
    attachmentJson: Array.isArray(record.attachments) ? JSON.stringify(record.attachments) : '[]',
  };
}

function parseCitations(raw) {
  return parseArray(raw);
}

/** JSON 数组列解析：空值 / 损坏一律返回空数组 */
function parseArray(raw) {
  if (!raw) return [];
  try {
    const list = JSON.parse(String(raw));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function recordFromRow(row) {
  if (!row) return null;
  return {
    schema: row.schema,
    id: row.id,
    system: row.system || '',
    machine: row.machine || '',
    part: row.part || '',
    productCategory: row.productCategory || '',
    productSubCategory: row.productSubCategory || '',
    material: row.material || '',
    failureMode: row.failureMode || '',
    failureCode: row.failureCode || '',
    failureModeImage: row.failureModeImage || '',
    failureEffect: row.failureEffect || '',
    failureCause: row.failureCause || '',
    failureCategory: row.failureCategory || '',
    causeCategory: row.causeCategory || '',
    causeCode: row.causeCode || '',
    apLevel: row.apLevel || '',
    rpn: row.rpn == null ? null : Number(row.rpn),
    failureModeMaster: row.failureModeMaster || '',
    failureCauseMaster: row.failureCauseMaster || '',
    failureEffectMaster: row.failureEffectMaster || '',
    riskLevel: row.riskLevel || '',
    severity: row.severity || '',
    occurrence: row.occurrence || '',
    detection: row.detection || '',
    severityBefore: row.severityBefore || '',
    occurrenceBefore: row.occurrenceBefore || '',
    detectionBefore: row.detectionBefore || '',
    action: row.action || '',
    measureActual: row.measureActual || '',
    measureType: row.measureType || '',
    status: row.status || '',
    statusHistory: (() => {
      if (!row.statusHistory) return [];
      try { return JSON.parse(row.statusHistory); } catch { return []; }
    })(),
    verificationStatus: row.verificationStatus || '',
    designGuide: row.designGuide || '',
    conclusion: row.conclusion || '',
    keywords: row.keywords || '',
    actionImage: row.actionImage || '',
    remark: row.remark || '',
    owner: row.owner || '',
    recordDate: row.recordDate || '',
    sourceSheet: row.sourceSheet || '',
    citations: parseCitations(row.citationLog),
    createdAt: row.createdAt || '',
    updatedAt: row.updatedAt || '',
    createdBy: row.createdBy || '',
    createdByDisplay: row.createdByDisplay || '',
    updatedBy: row.updatedBy || '',
    revision: Number(row.revision) > 0 ? Number(row.revision) : 1,
    useCount: Number(row.useCount) > 0 ? Number(row.useCount) : 0,
    // P0 新列：旧文件缺列时由渲染进程 parseFmeaRecord 按默认值补齐
    layer: row.layer || '',
    entryType: row.entryType || '',
    methodVersion: row.methodVersion || '',
    confidentiality: row.confidentiality || '',
    scope: row.scope || '',
    family: row.family || '',
    linkedProject: row.linkedProject || '',
    stage: row.stage || '',
    preparedBy: row.preparedBy || '',
    reviewedBy: row.reviewedBy || '',
    approvedBy: row.approvedBy || '',
    approvedAt: row.approvedAt || '',
    reviewDueAt: row.reviewDueAt || '',
    sourceRef: row.sourceRef || '',
    attachment: row.attachment || '',
    actionNo: row.actionNo || '',
    actionCategory: row.actionCategory || '',
    actionPlanDate: row.actionPlanDate || '',
    actionDoneDate: row.actionDoneDate || '',
    actionCloseDate: row.actionCloseDate || '',
    actionStatus: row.actionStatus || '',
    actionVerifyMethod: row.actionVerifyMethod || '',
    actionVerifyResult: row.actionVerifyResult || '',
    // P1 新列：旧文件缺列时由渲染进程 parseFmeaRecord 按 revision 推导版本
    version: row.version || '',
    supersededBy: row.supersededBy || '',
    // 变更单：旧文件没有 changesJson 列 → 返回空数组，不报错
    changes: parseArray(row.changesJson),
    // 审计日志：旧文件没有 auditJson 列 → 返回空数组，不报错
    auditLog: parseArray(row.auditJson),
    // 复用关系：旧文件没有 reuseJson 列 → 返回空数组，不报错
    reuseLinks: parseArray(row.reuseJson),
    // P2 导入映射补齐列：旧文件缺列回退空串
    title: row.title || '',
    legacyCode: row.legacyCode || '',
    preventionControl: row.preventionControl || '',
    detectionControl: row.detectionControl || '',
    rationale: row.rationale || '',
    reviewCycleDays: row.reviewCycleDays || '',
    lastReviewAt: row.lastReviewAt || '',
    // P2 源编码：旧文件缺列回退空串
    sourceCode: row.sourceCode || '',
    // 失效链归组：旧文件缺列回退空串
    chainNo: row.chainNo || '',
    groupId: row.groupId || '',
    // 审核 / 批准签核：旧文件没有 signoffJson 列 → 返回空数组
    signoffs: parseArray(row.signoffJson),
    // 证据附件：旧文件没有 attachmentJson 列 → 返回空数组
    attachments: parseArray(row.attachmentJson),
  };
}

/** 写入 Parquet；overwrite=false 且目标存在时抛出 code=EEXIST */
async function writeFmeaParquet(filePath, record, overwrite) {
  if (fs.existsSync(filePath) && !overwrite) {
    const err = new Error('同名 FMEA 记录已存在');
    err.code = 'EEXIST';
    throw err;
  }
  const tmpPath = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${Date.now()}.tmp`);
  try {
    const writer = await ParquetWriter.openFile(fmeaSchema, tmpPath);
    await writer.appendRow(rowFromRecord(record));
    await writer.close();
    if (fs.existsSync(filePath)) fs.rmSync(filePath);
    fs.renameSync(tmpPath, filePath);
  } finally {
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
  }
}

async function readFmeaParquet(filePath) {
  const reader = await ParquetReader.openFile(filePath);
  try {
    const cursor = reader.getCursor();
    const row = await cursor.next();
    return recordFromRow(row);
  } finally {
    await reader.close();
  }
}

/* ============ 旧版本只读归档（《FMEA 库建立策略》9.3「旧版只读归档」） ============ */

/** 历史版本目录：与条目文件同级，不进库列表、不参与编号 */
function historyDirOf(filePath) {
  return path.join(path.dirname(filePath), '_history');
}

/**
 * 把当前文件复制到 _history，文件名带版本与修订号：`FM-...@V1.0-r3.parquet`。
 * 同版本同修订已归档过时不重复复制。返回归档文件名（未归档返回空串）。
 */
function archiveFmeaVersion(filePath, snapshot) {
  if (!fs.existsSync(filePath)) return '';
  const dir = historyDirOf(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.basename(filePath).replace(/\.parquet$/i, '');
  const version = str(snapshot && snapshot.version) || 'V0.0';
  const revision = Number(snapshot && snapshot.revision) > 0 ? Math.trunc(Number(snapshot.revision)) : 0;
  const name = `${base}@${version}-r${revision}.parquet`;
  const target = path.join(dir, name);
  if (fs.existsSync(target)) return '';
  fs.copyFileSync(filePath, target);
  return name;
}

/** 列出某个条目的历史版本（新归档在前） */
function listFmeaVersions(filePath) {
  const dir = historyDirOf(filePath);
  const base = path.basename(filePath).replace(/\.parquet$/i, '');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.startsWith(`${base}@`) || !/\.parquet$/i.test(name)) continue;
    const full = path.join(dir, name);
    let stat = null;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    const m = /@(.*)-r(\d+)\.parquet$/i.exec(name);
    out.push({
      name,
      path: full,
      version: m ? m[1] : '',
      revision: m ? Number(m[2]) : 0,
      savedAt: stat.mtime.toISOString(),
      size: stat.size,
    });
  }
  // 修订号大的在前；修订号相同时按归档时间倒序
  out.sort((a, b) => b.revision - a.revision || b.savedAt.localeCompare(a.savedAt));
  return out;
}

module.exports = {
  writeFmeaParquet,
  readFmeaParquet,
  archiveFmeaVersion,
  listFmeaVersions,
  historyDirOf,
};
