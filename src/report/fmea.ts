/**
 * FMEA库数据模型
 *
 * 存放目录：知识经验库\FMEA Library（各版本统一使用共享盘地址）
 * 一条 FMEA 记录 = 一张知识卡片 = 一个 .parquet 文件，文件名即编号：
 *   新建条目 FM-CAS-CASE-A-0001.parquet（V3）；历史编号 FM-2026-001 / FM-A-A03-001-v01 保持原名不改。
 *
 * 字段沿用技术中心《FMEA 案例收集》表格：
 *   机种名称 / 部件名称 / 本体使用材料 / 潜在的失效模式 / 失效模式图片
 *   潜在的失效后果 / 潜在的失效起因·机理 / 建议的措施 / 措施对策图片 / 备注
 *   责任人 / 记录时间
 * 另加平台字段：编号、来源工作表、录入人、版本、复用次数，便于检索与追溯。
 */

import { cleanFileName } from './db';
import { parseFmeaAudit, type FmeaAuditEntry } from './fmeaAudit';
import { parseFmeaChanges, pendingChangeCount, type FmeaChange } from './fmeaChanges';
import { parseFmeaReuse, type FmeaReuseLink } from './fmeaReuse';
import { parseFmeaSignoffs, type FmeaSignoff } from './fmeaSignoff';
import { computeAp, type ApLevel } from './fmeaRatings';
import {
  normalizeFailureMode,
  normalizeFailureCause,
  normalizeFailureEffect,
  type FailureModeMaster,
  type FailureCauseMaster,
  type FailureEffectMaster,
} from './fmeaWordTables';

/** 方便 UI 层直接使用 SOD 锚点和 AP 徽标元数据 */
export { S_SCALE, O_SCALE, D_SCALE, AP_META, type ApLevel } from './fmeaRatings';

/** 主词类型别名（空字符串表示未能归并） */
export type FmeaMasterWord = '' | FailureModeMaster | FailureCauseMaster | FailureEffectMaster;

/**
 * 记录 schema：v2 在 v1 基础上增加
 * 分层 / 条目类型 / 方法版本 / 密级 / 七步法要素 / 措施日期闭环 等字段。
 * 读取 v1 旧文件时按默认值补齐，不报错、不做物理迁移。
 */
export const FMEA_SCHEMA = 'ctr-fmea-v2';
/** 旧版 schema（只读兼容） */
export const FMEA_SCHEMA_V1 = 'ctr-fmea-v1';

/** 风险等级：历史案例没有 S/O/D 时按定性规则给出高/中/低 */
export type RiskLevel = '' | '高' | '中' | '低';
export const RISK_LEVELS: RiskLevel[] = ['高', '中', '低'];

/**
 * 状态机（8 态）：草稿 → 评审 → 发布 → 应用 → 待复审 → 已修订 → 重新评审；
 * 各阶段可作废（终态）或归档，归档后只能重新发起评审。
 */
export type FmeaStatus =
  | 'draft'
  | 'review'
  | 'published'
  | 'applied'
  | 'reviewDue'
  | 'revised'
  | 'voided'
  | 'archived';

/** 状态展示顺序（筛选条 / 批量按钮 / 工作表统计共用） */
export const FMEA_STATUS_ORDER: FmeaStatus[] = [
  'draft',
  'review',
  'published',
  'applied',
  'reviewDue',
  'revised',
  'voided',
  'archived',
];

/** 状态机：各状态允许的下一个状态（显式枚举，不做隐式跳转） */
const STATUS_TRANSITIONS: Record<FmeaStatus, FmeaStatus[]> = {
  draft: ['review', 'voided'],                                           // 草稿 → 提交评审 / 直接作废
  review: ['published', 'draft', 'voided'],                              // 评审 → 通过发布 / 打回草稿 / 作废
  published: ['applied', 'reviewDue', 'revised', 'voided', 'archived'],  // 发布 → 应用 / 待复审 / 修订 / 作废 / 归档
  applied: ['reviewDue', 'revised', 'voided', 'archived'],               // 应用 → 待复审 / 修订 / 作废 / 归档
  reviewDue: ['review', 'revised', 'voided', 'archived'],                // 待复审 → 重新评审 / 修订 / 作废 / 归档
  revised: ['review', 'archived'],                                       // 已修订 → 重新评审 / 归档
  voided: [],                                                            // 已作废：终态
  archived: ['review'],                                                  // 归档 → 只能重新发起评审
};

/** 状态的人类可读标签 */
export const FMEA_STATUS_META: Record<FmeaStatus, { label: string; hint: string }> = {
  draft:     { label: '草稿',   hint: '编辑中，尚未提交评审' },
  review:    { label: '评审中', hint: '等待专业组长与质量评审' },
  published: { label: '已发布', hint: '评审通过，可被设计人员引用' },
  applied:   { label: '应用中', hint: '已被在研项目引用或正在使用' },
  reviewDue: { label: '待复审', hint: '已到复审日期，需确认结论是否仍然有效' },
  revised:   { label: '已修订', hint: '内容已更新，需重新评审后生效' },
  voided:    { label: '已作废', hint: '结论被证伪或不再适用（终态，不可再流转）' },
  archived:  { label: '归档',   hint: '长期不再使用，需要时可重新发起评审' },
};

/**
 * 证据附件（《FMEA 库建立策略》4.4「证据留存」）
 * 文件本体存放在 FMEA 库同级 `_attachments/<条目>/` 目录，记录里只存索引信息，
 * 打开时按 path 定位；旧记录没有该字段时按空数组兼容。
 */
export interface FmeaAttachment {
  /** 原始文件名（展示与导出用） */
  name: string;
  /** 库内附件绝对路径 */
  path: string;
  /** 文件大小（字节） */
  size: number;
  /** 添加时间（ISO） */
  addedAt: string;
  /** 添加人账号 */
  addedBy: string;
  /** 说明（可选，如「3 万公里路试报告」） */
  note?: string;
}

/** 解析附件数组：兼容 JSON 字符串 / 数组，非法项丢弃，不报错 */
export function parseFmeaAttachments(raw: unknown): FmeaAttachment[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) return [];
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: FmeaAttachment[] = [];
  for (const item of list) {
    const rec = item as Partial<FmeaAttachment> | null;
    if (!rec || typeof rec !== 'object') continue;
    const name = String(rec.name || '').trim();
    const filePath = String(rec.path || '').trim();
    if (!name || !filePath) continue;
    const size = Number(rec.size);
    out.push({
      name,
      path: filePath,
      size: Number.isFinite(size) && size > 0 ? Math.trunc(size) : 0,
      addedAt: String(rec.addedAt || ''),
      addedBy: String(rec.addedBy || ''),
      ...(rec.note ? { note: String(rec.note) } : {}),
    });
  }
  return out;
}

/** 状态变更历史（每次转换追加一条，不覆盖） */
export interface FmeaStatusChange {  from: FmeaStatus;
  to: FmeaStatus;
  at: string; // ISO 时间
  by: string; // 操作人（display name 或 username）
  note?: string; // 变更原因 / 评审意见（可选）
}

/**
 * 尝试把条目从 current 状态转到 target 状态。
 * 成功返回 { ok: true, newStatus, historyEntry }；失败返回 { ok: false, reason }。
 * 外部调用方需要自行把 historyEntry 追加到 record.statusHistory 数组。
 */
export function tryTransitStatus(
  current: FmeaStatus,
  target: FmeaStatus,
  actor: string,
  note?: string,
  now = new Date().toISOString(),
): { ok: true; newStatus: FmeaStatus; entry: FmeaStatusChange } | { ok: false; reason: string } {
  if (current === target) return { ok: false, reason: '已是该状态' };
  const allowed = STATUS_TRANSITIONS[current];
  if (!allowed.includes(target)) {
    return {
      ok: false,
      reason: `不允许从 ${FMEA_STATUS_META[current].label} 转到 ${FMEA_STATUS_META[target].label}`,
    };
  }
  return {
    ok: true,
    newStatus: target,
    entry: { from: current, to: target, at: now, by: actor, note },
  };
}

/** 查询某个状态允许的下一个状态列表（用于 UI 渲染转换按钮） */
export function allowedNextStatuses(status: FmeaStatus): FmeaStatus[] {
  return STATUS_TRANSITIONS[status];
}

/** 状态元数据映射（供 UI 查表用） */
export function statusMeta(s: FmeaStatus): { label: string; hint: string } {
  return FMEA_STATUS_META[s];
}

/** 系统类别（固定值 + 自定义输入） */
export const FMEA_SYSTEM_OPTIONS = ['进气系统', '热管理系统', '自定义'];

/** 受控字典：失效分类 / 原因分类 / 措施类型 / 验证状态 */
export const FAILURE_CATEGORIES = ['开裂', '断裂', '变形', '脱落', '泄漏', '堵塞', '异响', '磨损', '外观', '尺寸', '功能', '其他'];
export const CAUSE_CATEGORIES = ['设计', '材料', '工艺', '装配', '使用', '其他'];
export const MEASURE_TYPES = ['设计', '材料', '工艺', '检测'];
export const VERIFY_STATUSES = ['未验证', '已验证', '已验证有效'];

/* ============ 库分层 / 条目类型 / 方法版本 / 密级 / 阶段 / 措施闭环 ============ */

/** 库分层：基础层 → 家族层 → 项目层 → 案例层（字段化分层，不做物理分库） */
export type FmeaLayer = '基础层' | '家族层' | '项目层' | '案例层';
export const FMEA_LAYERS: FmeaLayer[] = ['基础层', '家族层', '项目层', '案例层'];

/** 条目类型 */
export type FmeaEntryType = 'DFMEA' | 'PFMEA' | 'FMEA-MSR' | 'FMECA' | '案例' | '模板' | '标准';
export const FMEA_ENTRY_TYPES: FmeaEntryType[] = [
  'DFMEA',
  'PFMEA',
  'FMEA-MSR',
  'FMECA',
  '案例',
  '模板',
  '标准',
];

/** 方法版本 */
export type FmeaMethodVersion = 'AIAG&VDA 第五版' | 'AIAG 第四版' | '企业旧版';
export const FMEA_METHOD_VERSIONS: FmeaMethodVersion[] = [
  'AIAG&VDA 第五版',
  'AIAG 第四版',
  '企业旧版',
];

/** 密级 */
export type FmeaConfidentiality = '公开' | '内部' | '秘密' | '机密';
export const FMEA_CONFIDENTIALITIES: FmeaConfidentiality[] = ['公开', '内部', '秘密', '机密'];

/** 阶段（七步法「定义范围」用受控选项，也允许自定义文本） */
export const FMEA_STAGES = ['概念', '设计', '过程设计', '试制', '量产', '售后'];

/** 措施类别：预防 / 探测（空串表示未填） */
export type FmeaActionCategory = '' | '预防' | '探测';
export const ACTION_CATEGORIES: Array<'预防' | '探测'> = ['预防', '探测'];

/** 措施状态：未开始 → 进行中 → 已完成 → 已关闭 */
export type FmeaActionStatus = '' | '未开始' | '进行中' | '已完成' | '已关闭';
export const ACTION_STATUSES: Array<'未开始' | '进行中' | '已完成' | '已关闭'> = [
  '未开始',
  '进行中',
  '已完成',
  '已关闭',
];

/* ============ 三维分类字典（产品维 / 失效模式维 / 原因维） ============ */

export interface FmeaMinorClass {
  code: string;
  name: string;
  re: RegExp;
}

export interface FmeaMajorClass {
  code: string;
  name: string;
  re: RegExp;
  minors: FmeaMinorClass[];
}

/** 产品维：大类 A~J、小类编码（编码只增不改） */
export const PRODUCT_CLASSES: FmeaMajorClass[] = [
  {
    code: 'A', name: '空气滤清器总成', re: /空滤器|空气滤清器|空滤/,
    minors: [
      { code: 'A01', name: '上壳体', re: /上壳体|上盖|上壳/ },
      { code: 'A02', name: '下壳体', re: /下壳体|下盖|下壳/ },
      { code: 'A03', name: '滤芯总成', re: /滤芯总成/ },
      { code: 'A04', name: '密封圈/密封条', re: /密封圈|密封条/ },
      { code: 'A05', name: '卡扣/锁扣', re: /锁扣/ },
      { code: 'A06', name: '进气口/出气口', re: /出气口/ },
      { code: 'A07', name: '排水阀', re: /排水阀/ },
      { code: 'A08', name: '预滤/旋风分离', re: /旋风/ },
      { code: 'A09', name: '消声腔', re: /消声腔/ },
      { code: 'A10', name: '安装支架', re: /安装支架/ },
      { code: 'A11', name: '传感器座', re: /传感器座/ },
      { code: 'A12', name: '灰滤器/预滤器', re: /灰滤|预滤/ },
    ],
  },
  {
    code: 'B', name: '进气管道系统', re: /进气管道|管道|管路/,
    minors: [
      { code: 'B01', name: '脏管', re: /脏管|脏侧/ },
      { code: 'B02', name: '干净管', re: /干净管|洁净管|净管/ },
      { code: 'B03', name: '进气管', re: /进气管|进气软管/ },
      { code: 'B04', name: '出气管', re: /出气管/ },
      { code: 'B05', name: '波纹管', re: /波纹管|波纹/ },
      { code: 'B06', name: '变径管', re: /变径/ },
      { code: 'B07', name: '三通/分支', re: /三通|分支/ },
      { code: 'B08', name: '快插接头', re: /快插/ },
      { code: 'B09', name: '抱箍/卡箍', re: /抱箍|卡箍/ },
      { code: 'B10', name: '隔热罩', re: /隔热罩/ },
      { code: 'B11', name: '管道支架', re: /管道支架|管支架/ },
    ],
  },
  {
    code: 'C', name: '进气口与防护', re: /进气口|防护/,
    minors: [
      { code: 'C01', name: '进气口本体', re: /进气口/ },
      { code: 'C02', name: '格栅', re: /格栅/ },
      { code: 'C03', name: '雪挡/防雪罩', re: /雪挡|防雪/ },
      { code: 'C04', name: '涉水喉', re: /涉水喉/ },
      { code: 'C05', name: '排水结构', re: /排水口|排水结构/ },
      { code: 'C06', name: '防尘罩/预滤', re: /防尘罩/ },
    ],
  },
  {
    code: 'D', name: '消声与谐振', re: /消声|消音|谐振/,
    minors: [
      { code: 'D01', name: 'Helmholtz 谐振腔', re: /谐振腔|赫姆霍兹|helmholtz/i },
      { code: 'D02', name: '四分之一波长管', re: /波长管/ },
      { code: 'D03', name: '多腔消声器', re: /消声器|消音器/ },
      { code: 'D04', name: '穿孔板/吸声棉', re: /穿孔板|吸声棉/ },
      { code: 'D05', name: '消声器壳体', re: /消声器壳/ },
    ],
  },
  {
    code: 'E', name: '滤芯与过滤介质', re: /滤芯|过滤介质/,
    minors: [
      { code: 'E01', name: '滤纸', re: /滤纸/ },
      { code: 'E02', name: '无纺布', re: /无纺布/ },
      { code: 'E03', name: '端盖', re: /端盖/ },
      { code: 'E04', name: '骨架/网板', re: /骨架|网板/ },
      { code: 'E05', name: '密封条', re: /密封条/ },
      { code: 'E06', name: '滤芯总成', re: /滤芯/ },
    ],
  },
  {
    code: 'F', name: '密封、连接与固定', re: /密封|连接|固定/,
    minors: [
      { code: 'F01', name: 'O 形圈', re: /o\s*形圈|o-ring/i },
      { code: 'F02', name: '异形密封', re: /异形密封/ },
      { code: 'F03', name: '卡扣', re: /卡扣/ },
      { code: 'F04', name: '快插', re: /快插/ },
      { code: 'F05', name: '抱箍', re: /抱箍|卡箍/ },
      { code: 'F06', name: '螺纹/嵌件', re: /螺纹|嵌件|螺栓|螺钉/ },
      { code: 'F07', name: '支架/缓冲垫', re: /支架|缓冲垫/ },
    ],
  },
  {
    code: 'G', name: 'PCV/EGR/增压管路', re: /pcv|egr|增压|中冷/i,
    minors: [
      { code: 'G01', name: 'PCV 管路', re: /pcv/i },
      { code: 'G02', name: 'EGR 转接管', re: /egr/i },
      { code: 'G03', name: '增压/中冷管路', re: /增压|中冷|涡轮/ },
      { code: 'G04', name: '混合阀壳体', re: /混合阀/ },
    ],
  },
  {
    code: 'H', name: '新能源进气与气体处理', re: /新能源|吸附|增湿/,
    minors: [
      { code: 'H01', name: 'FCV 吸附模块', re: /fcv|吸附/i },
      { code: 'H02', name: '水汽分离', re: /水汽分离|水分离/ },
      { code: 'H03', name: '去离子器', re: /去离子/ },
      { code: 'H04', name: '增湿器接口', re: /增湿/ },
    ],
  },
  {
    code: 'I', name: '传感器/加热/附件', re: /传感器|加热|线束/,
    minors: [
      { code: 'I01', name: 'MAF/MAP 传感器座', re: /maf|map|流量传感器/i },
      { code: 'I02', name: '温度/压力传感器', re: /温度传感器|压力传感器/ },
      { code: 'I03', name: '加热器', re: /加热器|加热/ },
      { code: 'I04', name: '线束固定', re: /线束/ },
    ],
  },
  {
    code: 'J', name: '热管理与油滤（扩展）', re: /水路|油滤|吸滤/,
    minors: [
      { code: 'J01', name: '水路板', re: /水路板/ },
      { code: 'J02', name: '流道板', re: /流道板/ },
      { code: 'J03', name: '电机机油滤', re: /机油滤|机滤/ },
      { code: 'J04', name: '吸滤器', re: /吸滤/ },
    ],
  },
];

/** 失效模式维：F01~F18 */
export const FAILURE_CODES: Array<{ code: string; name: string; re: RegExp }> = [
  { code: 'F01', name: '开裂/断裂', re: /开裂|裂纹|裂缝|龟裂|断裂|折断|脆断/ },
  { code: 'F02', name: '泄漏/密封失效', re: /泄漏|漏气|漏油|渗漏|泄露|渗油/ },
  { code: 'F03', name: '变形/翘曲', re: /变形|翘曲|扭曲|凹陷/ },
  { code: 'F04', name: '脱落/松脱/分离', re: /脱落|脱开|松脱|掉落|脱胶|分离/ },
  { code: 'F05', name: '堵塞/流通不足', re: /堵塞|阻塞|堵死|流通不足|压差高/ },
  { code: 'F06', name: '异响/噪声/啸叫', re: /异响|噪声|噪音|啸叫/ },
  { code: 'F07', name: '磨损/磨蚀', re: /磨损|磨蚀|磨穿|刮擦/ },
  { code: 'F08', name: '外观缺陷', re: /外观|缩痕|飞边|毛刺|色差|喷霜|划伤/ },
  { code: 'F09', name: '尺寸/装配干涉', re: /尺寸|超差|公差|装配干涉|干涉/ },
  { code: 'F10', name: '功能/性能不足', re: /性能不足|效率不足|过滤效率|流阻|消声量|分离效率/ },
  { code: 'F11', name: '老化/腐蚀/水解', re: /老化|腐蚀|水解/ },
  { code: 'F12', name: '振动疲劳', re: /振动疲劳|疲劳断裂|疲劳开裂|交变载荷/ },
  { code: 'F13', name: '焊接/粘接失效', re: /焊接失效|焊缝|脱焊|粘接失效|胶接|热板焊/ },
  { code: 'F14', name: '插接/连接失效', re: /插接|快插失效|抱箍松脱|螺纹失效|连接失效/ },
  { code: 'F15', name: '结冰/冷凝/吸水', re: /结冰|冷凝|吸水|进水/ },
  { code: 'F16', name: '污染/异物', re: /污染|异物|粉尘|颗粒/ },
  { code: 'F17', name: '电气/传感器失效', re: /电气|传感器|信号|断路|短路/ },
  { code: 'F18', name: '热变形/热老化', re: /热变形|热老化|高温变形|受热变形/ },
];

/** 原因维：设计 D / 材料 M / 工艺 P / 制造 Mf + 细类 */
export const CAUSE_CODES: Array<{ code: string; name: string; re: RegExp }> = [
  { code: 'D01', name: '强度/刚度不足', re: /强度|刚度|应力/ },
  { code: 'D02', name: '圆角/壁厚/过渡不当', re: /圆角|壁厚|过渡|突变/ },
  { code: 'D03', name: '卡扣/锁止设计不当', re: /卡扣|锁止|倒扣/ },
  { code: 'D04', name: '密封槽/压缩量不当', re: /密封槽|压缩量|压缩率/ },
  { code: 'D05', name: '公差链/间隙不当', re: /公差|间隙|面差|尺寸链/ },
  { code: 'D06', name: '流道/截面/排水不当', re: /流道|截面|排水/ },
  { code: 'D07', name: '消声腔/模态不当', re: /消声腔|模态|共振|腔体|频率/ },
  { code: 'D08', name: '材料选型不当', re: /选型|选材/ },
  { code: 'D09', name: '防错/装配导向不足', re: /防错|装配导向|导向|盲装/ },
  { code: 'D10', name: '热/振动/疲劳考虑不足', re: /热膨胀|振动|疲劳/ },
  { code: 'D11', name: '防尘/防水/防冰不足', re: /防尘|防水|防冰|涉水|密封等级/ },
  { code: 'D12', name: '进气口布置不合理', re: /进气口.*(布置|位置|朝向|方向|高度)|(布置|位置|朝向|方向).*进气口/ },
  { code: 'M01', name: '牌号/等级选错', re: /牌号|等级选/ },
  { code: 'M02', name: '玻纤含量/取向/分布', re: /玻纤|玻璃纤维/ },
  { code: 'M03', name: '耐温/耐油/耐水解不足', re: /耐温|耐油|耐水解/ },
  { code: 'M04', name: '耐候/耐 UV 不足', re: /耐候|uv|紫外/i },
  { code: 'M05', name: '吸湿/喷霜/相容性', re: /吸湿|喷霜|相容/ },
  { code: 'M06', name: '回料/批次波动', re: /回料/ },
  { code: 'M07', name: '密封材料压缩永久变形', re: /压缩永久变形|永久变形/ },
  { code: 'M08', name: '滤纸克重/透气度/挺度', re: /克重|透气度|挺度/ },
  { code: 'M09', name: '金属腐蚀/镀层', re: /腐蚀|镀层/ },
  { code: 'P01', name: '注塑温度/压力/保压/冷却', re: /注塑|保压|冷却/ },
  { code: 'P02', name: '焊接参数', re: /焊接|热板焊|超声焊|激光焊|振动焊/ },
  { code: 'P03', name: '粘接/胶量/固化', re: /粘接|胶量|固化|点胶/ },
  { code: 'P04', name: '装配顺序/扭矩/压装', re: /装配|扭矩|压装|拧紧/ },
  { code: 'P05', name: '热处理/退火/表面处理', re: /热处理|退火|表面处理/ },
  { code: 'P06', name: '清洗/包装/防护', re: /清洗|包装/ },
  { code: 'P07', name: '工装夹具/定位', re: /工装|夹具|定位/ },
  { code: 'P08', name: '模具温度/排气/浇口', re: /模具温度|排气|浇口/ },
  { code: 'Mf01', name: '设备精度/磨损', re: /设备精度|设备磨损|设备/ },
  { code: 'Mf02', name: '模具磨损/维修', re: /模具磨损|模具维修/ },
  { code: 'Mf03', name: '尺寸偏差/飞边/毛刺', re: /尺寸偏差|飞边|毛刺/ },
  { code: 'Mf04', name: '缩痕/熔接痕/流痕', re: /缩痕|熔接痕|流痕/ },
  { code: 'Mf05', name: '错位/缺料/混料', re: /错位|缺料|混料/ },
  { code: 'Mf06', name: '污染/异物/洁净度', re: /污染|异物|洁净度/ },
  { code: 'Mf07', name: '人为操作/漏工序', re: /人为|漏工序|操作不当/ },
  { code: 'Mf08', name: '批次一致性/来料批次', re: /批次一致性|来料批次/ },
  { code: 'Mf09', name: '环境温湿度', re: /环境温|温湿度/ },
];

/** 匹配优先级：先具体现象，再通用现象 */
const FAILURE_MATCH_ORDER = ['F18', 'F17', 'F14', 'F13', 'F12', 'F11', 'F16', 'F15', 'F10', 'F09', 'F08', 'F07', 'F06', 'F05', 'F04', 'F03', 'F02', 'F01'];

/** 匹配优先级：先设计（判断责任更具体），再材料、工艺、制造 */
const CAUSE_MATCH_ORDER = [
  'D03', 'D04', 'D06', 'D12', 'D07', 'D08', 'D09', 'D10', 'D11', 'D01', 'D02', 'D05',
  'M07', 'M08', 'M09', 'M03', 'M04', 'M05', 'M06', 'M02', 'M01',
  'P02', 'P03', 'P01', 'P04', 'P05', 'P06', 'P07', 'P08',
  'Mf01', 'Mf02', 'Mf03', 'Mf04', 'Mf05', 'Mf06', 'Mf07', 'Mf08', 'Mf09',
];

/** 产品大类下拉选项（值形如「A 空气滤清器总成」） */
export function productMajorOptions(): string[] {
  return PRODUCT_CLASSES.map((m) => `${m.code} ${m.name}`);
}

/** 产品小类下拉选项（值形如「A01 上壳体」） */
export function productMinorOptions(): string[] {
  return PRODUCT_CLASSES.flatMap((m) => m.minors.map((x) => `${x.code} ${x.name}`));
}

/** 失效模式编码下拉选项 */
export function failureCodeOptions(): string[] {
  return FAILURE_CODES.map((f) => `${f.code} ${f.name}`);
}

/** 原因编码下拉选项（含四个原因大类兜底项） */
export function causeCodeOptions(): string[] {
  return ['D 设计', 'M 材料', 'P 工艺', 'Mf 制造', ...CAUSE_CODES.map((c) => `${c.code} ${c.name}`)];
}

/** 取编码值的前缀（A01 / F01 / D03 / Mf04） */
export function classCode(value: string): string {
  const m = String(value || '').match(/^([A-J]|F\d{2}|Mf\d{2}|[DMP]\d{2})/);
  return m ? m[1] : '';
}

/** 按部件名称（为空时退回系统）归类到大类/小类 */
export function classifyProduct(text: string): { major: string; minor: string } {
  const s = String(text || '').trim();
  if (!s) return { major: 'U 未分类', minor: '' };
  for (const major of PRODUCT_CLASSES) {
    for (const m of major.minors) {
      if (m.re.test(s)) return { major: `${major.code} ${major.name}`, minor: `${m.code} ${m.name}` };
    }
  }
  for (const major of PRODUCT_CLASSES) {
    if (major.re.test(s)) return { major: `${major.code} ${major.name}`, minor: '' };
  }
  return { major: 'U 未分类', minor: '' };
}

/** 记录的产品大类（旧记录没有编码时按部件名称即时推导） */
export function productMajorOf(rec: Pick<FmeaRecord, 'part' | 'system' | 'productCategory'>): string {
  return rec.productCategory || classifyProduct(rec.part || rec.system).major;
}

/** 记录的产品小类（旧记录即时推导，取不到小类返回空串） */
export function productMinorOf(rec: Pick<FmeaRecord, 'part' | 'system' | 'productSubCategory'>): string {
  if (rec.productSubCategory) return rec.productSubCategory;
  return classifyProduct(rec.part || rec.system).minor;
}

/** 失效模式编码：优先取已填编码，否则按现象文字匹配 F01~F18 */
export function deriveFailureCode(draft: FmeaDraft): string {
  if (draft.failureCode) return draft.failureCode;
  const text = [draft.failureMode, draft.failureEffect, draft.failureCause, draft.failureCategory, draft.conclusion].join(' ');
  for (const code of FAILURE_MATCH_ORDER) {
    const hit = FAILURE_CODES.find((f) => f.code === code);
    if (hit && hit.re.test(text)) return `${hit.code} ${hit.name}`;
  }
  const byCategory: Record<string, string> = {
    开裂: 'F01', 断裂: 'F01', 变形: 'F03', 脱落: 'F04', 泄漏: 'F02', 堵塞: 'F05',
    异响: 'F06', 磨损: 'F07', 外观: 'F08', 尺寸: 'F09', 功能: 'F10',
  };
  const code = byCategory[draft.failureCategory || deriveFailureCategory(draft)];
  if (code) {
    const hit = FAILURE_CODES.find((f) => f.code === code);
    if (hit) return `${hit.code} ${hit.name}`;
  }
  return '';
}

/** 原因编码：优先取已填编码，否则按原因文字匹配 D/M/P/Mf 细类 */
export function deriveCauseCode(draft: FmeaDraft): string {
  if (draft.causeCode) return draft.causeCode;
  const text = [draft.failureCause, draft.action, draft.measureType, draft.remark].join(' ');
  for (const code of CAUSE_MATCH_ORDER) {
    const hit = CAUSE_CODES.find((c) => c.code === code);
    if (hit && hit.re.test(text)) return `${hit.code} ${hit.name}`;
  }
  const category = draft.causeCategory || deriveCauseCategory(draft);
  if (category === '设计') return 'D 设计';
  if (category === '材料') return 'M 材料';
  if (category === '工艺') return 'P 工艺';
  if (category === '装配') return 'P04 装配顺序/扭矩/压装';
  return '';
}

/** 引用记录：哪个项目、谁、何时引用了这条案例 */
export interface FmeaCitation {
  projectId: string;
  projectName: string;
  username: string;
  displayName: string;
  at: string;
  /** 引用说明：用于哪个零部件 / 为什么引用（操作者填写，可为空） */
  note?: string;
  /** 引用时的被引用条目版本（P1 留痕，旧引用没有该字段） */
  version?: string;
}

/** 卡片内容（可编辑部分） */
export interface FmeaDraft {
  system: string; // 系统 / 子系统
  machine: string; // 机种名称
  part: string; // 部件名称
  title: string; // 条目名称 / 标题（基础组，可空；发布时缺失只提示）
  productCategory: string; // 产品大类（如 A 空气滤清器总成）
  productSubCategory: string; // 产品小类（如 A01 上壳体）
  material: string; // 本体使用材料
  failureMode: string; // 潜在的失效模式
  failureCode: string; // 失效模式编码（F01~F18）
  failureModeImage: string; // 失效模式图片（原表内嵌图片在此仅留标记）
  failureEffect: string; // 潜在的失效后果
  failureCause: string; // 潜在的失效起因 / 机理
  preventionControl: string; // 预防控制（失效链组，描述降低发生度的现行控制）
  detectionControl: string; // 探测控制（失效链组，描述提高检出率的现行控制）
  failureCategory: string; // 失效分类（受控字典）
  causeCategory: string; // 原因分类（设计/材料/工艺/装配/使用）
  causeCode: string; // 原因编码（D/M/P/Mf + 细类）
  riskLevel: RiskLevel; // 风险等级（历史：高/中/低；新：由 AP 自动推导）
  apLevel: ApLevel | ''; // AIAG-VDA 行动优先级（H/M/L），由 S/O/D 自动计算
  rpn: number | null; // RPN 仅作参考（AP 优先）
  failureModeMaster: FailureModeMaster | ''; // 失效模式主词（归并后）
  failureCauseMaster: FailureCauseMaster | ''; // 失效原因主词（归并后）
  failureEffectMaster: FailureEffectMaster | ''; // 失效后果主词（归并后）
  severity: string; // S 严重度 1~10，措施前评分（空串表示未填）
  occurrence: string; // O 频度 1~10，措施前评分
  detection: string; // D 探测度 1~10，措施前评分
  rationale: string; // 评分依据 / S-O-D 判定依据（风险组，可空）
  severityBefore: string; // 措施后 S 评分（空串=未留痕；历史字段名 *Before，主字段 severity 为措施前值）
  occurrenceBefore: string; // 措施后 O
  detectionBefore: string; // 措施后 D
  action: string; // 建议的措施
  measureActual: string; // 实际采取的措施（区别于建议措施；验证后回填）
  measureType: string; // 措施类型
  verificationStatus: string; // 验证状态
  designGuide: string; // 设计规避（逐条换行）
  conclusion: string; // 一句话结论（≤40 字）
  keywords: string; // 关键词 / 同义词
  actionImage: string; // 措施对策图片 / 示例（同上）
  remark: string; // 备注
  owner: string; // 责任人
  recordDate: string; // 记录时间（YYYY-MM-DD，识别不了时保留原文）
  /* ---- P0：库分层与条目属性 ---- */
  layer: FmeaLayer; // 分层（默认「案例层」）
  entryType: FmeaEntryType; // 条目类型（默认「案例」）
  methodVersion: FmeaMethodVersion; // 方法版本（默认「企业旧版」）
  confidentiality: FmeaConfidentiality; // 密级（默认「内部」）
  scope: string; // 适用范围（文本）
  family: string; // 产品 / 工艺族
  linkedProject: string; // 关联项目 / 型号 / 产线
  stage: string; // 阶段（概念/设计/过程设计/试制/量产/售后，可自定义）
  /* ---- P1：独立版本号与替代关系（《FMEA 库建立策略》9.3） ---- */
  version: string; // 语义版本 Vx.y（草稿默认 V0.1，不占正式版本）
  supersededBy: string; // 作废时的替代条目编码（可空）
  legacyCode: string; // 历史编码 / 旧编码（管理组，仅用于追溯，不改文件名与 id）
  sourceCode: string; // 源编码 / 外部编码（管理组，导入表「编码」列，仅用于追溯）
  /* ---- 失效链归组：同一 FMEA 条目的多条失效链共用归组键 ---- */
  chainNo: string; // 失效链号（同一条目内 1..n）
  groupId: string; // 归组键（导入时取源编码，无则历史编码；空串表示未归组）
  /* ---- P0：七步法管理要素（编制/审核/批准/复审/来源） ---- */
  preparedBy: string; // 编制
  reviewedBy: string; // 审核
  approvedBy: string; // 批准
  approvedAt: string; // 批准日期 YYYY-MM-DD
  reviewDueAt: string; // 下次复审日期 YYYY-MM-DD
  reviewCycleDays: string; // 复审周期（天，字符串数字，可空）
  lastReviewAt: string; // 上次复审日期 YYYY-MM-DD
  sourceRef: string; // 来源（项目/报告/标准/外部资料）
  attachment: string; // 附件路径或链接
  /* ---- P0：措施日期闭环（措施编号 + 类别 + 计划/实际/关闭 + 验证） ---- */
  actionNo: string; // 措施编号（可留空）
  actionCategory: FmeaActionCategory; // 措施类别：预防 / 探测（可留空）
  actionPlanDate: string; // 计划完成日期 YYYY-MM-DD
  actionDoneDate: string; // 实际完成日期 YYYY-MM-DD
  actionCloseDate: string; // 关闭日期 YYYY-MM-DD
  actionStatus: FmeaActionStatus; // 措施状态（可留空）
  actionVerifyMethod: string; // 验证方法（多行）
  actionVerifyResult: string; // 验证结果（多行）
  status: FmeaStatus; // 当前状态：草稿/评审/发布/应用/待复审/修订/作废/归档
  statusHistory: FmeaStatusChange[]; // 状态变更历史（按时间正序）
}

export interface FmeaRecord extends FmeaDraft {
  schema: typeof FMEA_SCHEMA;
  id: string; // FM-2026-001
  sourceSheet: string; // 来源工作表（导入时记录）
  citations: FmeaCitation[]; // 引用记录（替代旧的手动「取用 +1」）
  changes: FmeaChange[]; // 变更单（《FMEA 库建立策略》7.3，旧记录按空数组兼容）
  auditLog: FmeaAuditEntry[]; // 字段级审计日志（《FMEA 库建立策略》9.5，旧记录按空数组兼容）
  signoffs: FmeaSignoff[]; // 审核 / 批准两级签核（9.4 职责分离，旧记录按空数组兼容）
  attachments: FmeaAttachment[]; // 证据附件（4.4 证据留存，旧记录按空数组兼容）
  reuseLinks: FmeaReuseLink[]; // 复用关系（来源 → 本条，旧记录按空数组兼容）
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  createdByDisplay: string;
  updatedBy: string;
  revision: number;
  useCount: number; // 旧版取用次数，仅作历史数据兼容
}

export type FmeaDraftKey = keyof FmeaDraft;

/** 表单 / 详情面板展示顺序（结构化字段按「基础 → 失效链 → 风险 → 措施 → 证据 → 管理」排列） */
export const FMEA_FIELDS: Array<{
  key: FmeaDraftKey;
  label: string;
  hint?: string;
  multiline?: boolean;
  options?: string[];
  allowCustom?: boolean;
  group?: string;
}> = [
  { key: 'system', label: '系统', hint: '固定选项或自定义输入', options: FMEA_SYSTEM_OPTIONS, allowCustom: true, group: '基础' },
  { key: 'machine', label: '机种名称', hint: '默认「通用」，可手动输入或覆盖', group: '基础' },
  { key: 'part', label: '部件名称', hint: '默认「未分类」，用于自动归类产品小类', group: '基础' },
  { key: 'productCategory', label: '产品大类', hint: 'A~J，来自分类字典', options: productMajorOptions(), group: '基础' },
  { key: 'productSubCategory', label: '产品小类', hint: '如 A01 上壳体', options: productMinorOptions(), group: '基础' },
  { key: 'material', label: '本体使用材料', hint: '如 PP-T20、PA66-GF30、SPCC', group: '基础' },
  { key: 'title', label: '条目名称/标题', hint: '一句话说明条目内容（发布时缺失只提示）', group: '基础' },
  { key: 'layer', label: '层级', hint: '基础层 / 家族层 / 项目层 / 案例层', options: FMEA_LAYERS, group: '分层与类型' },
  { key: 'entryType', label: '条目类型', hint: 'DFMEA / PFMEA / FMEA-MSR / FMECA / 案例 / 模板 / 标准', options: FMEA_ENTRY_TYPES, group: '分层与类型' },
  { key: 'methodVersion', label: '方法版本', hint: 'AIAG&VDA 第五版 / AIAG 第四版 / 企业旧版', options: FMEA_METHOD_VERSIONS, group: '分层与类型' },
  { key: 'confidentiality', label: '密级', hint: '公开 / 内部 / 秘密 / 机密', options: FMEA_CONFIDENTIALITIES, group: '分层与类型' },
  { key: 'scope', label: '适用范围', hint: '适用的产品/工况范围，如 乘用车进气系统 全系', multiline: true, group: '分层与类型' },
  { key: 'family', label: '产品/工艺族', hint: '如 空滤器总成族 / 注塑工艺族', group: '分层与类型' },
  { key: 'linkedProject', label: '关联项目/型号/产线', hint: '如 CT110 项目 / 一号注塑线', group: '分层与类型' },
  { key: 'stage', label: '阶段', hint: '概念 / 设计 / 过程设计 / 试制 / 量产 / 售后', options: FMEA_STAGES, allowCustom: true, group: '分层与类型' },
  { key: 'failureMode', label: '潜在的失效模式', hint: '一句话说清「坏成什么样」', multiline: true, group: '失效链' },
  { key: 'chainNo', label: '失效链号', hint: '同一 FMEA 条目的多链序号 1..n，可手填', group: '失效链' },
  { key: 'groupId', label: '失效链归组键', hint: '同一来源条目的多条失效链共用；导入时按源编码自动归组', group: '失效链' },
  { key: 'failureCategory', label: '失效分类', hint: '受控字典', options: FAILURE_CATEGORIES, group: '失效链' },
  { key: 'failureCode', label: '失效模式编码', hint: 'F01~F18', options: failureCodeOptions(), group: '失效链' },
  { key: 'failureCause', label: '潜在的失效起因 / 机理', hint: '分条填写，如 1. 壁厚不足', multiline: true, group: '失效链' },
  { key: 'causeCategory', label: '原因分类', hint: '设计/材料/工艺/装配/使用', options: CAUSE_CATEGORIES, group: '失效链' },
  { key: 'causeCode', label: '原因编码', hint: 'D/M/P/Mf + 细类', options: causeCodeOptions(), group: '失效链' },
  { key: 'preventionControl', label: '预防控制', hint: '现行控制中降低发生度的设计/工艺措施', multiline: true, group: '失效链' },
  { key: 'detectionControl', label: '探测控制', hint: '现行控制中提高检出率的检验/试验手段', multiline: true, group: '失效链' },
  { key: 'failureEffect', label: '潜在的失效后果', hint: '尽量量化：泄漏率、抱怨数、成本', multiline: true, group: '失效链' },
  { key: 'conclusion', label: '一句话结论', hint: '对设计的核心提醒，≤40 字', multiline: true, group: '失效链' },
  { key: 'severity', label: '严重度 S（前）', hint: '措施前评分，1~10，没有可留空', group: '风险' },
  { key: 'occurrence', label: '频度 O（前）', hint: '措施前评分，1~10，没有可留空', group: '风险' },
  { key: 'detection', label: '探测度 D（前）', hint: '措施前评分，1~10，没有可留空', group: '风险' },
  { key: 'rationale', label: '评分依据', hint: 'S/O/D 判定依据，便于复核评分口径', multiline: true, group: '风险' },
  { key: 'riskLevel', label: '风险等级', hint: '留空则按后果自动判定', options: RISK_LEVELS.filter(Boolean) as string[], group: '风险' },
  { key: 'severityBefore', label: '措施后 S', hint: '留空则表示未留痕', group: '措施后评分' },
  { key: 'occurrenceBefore', label: '措施后 O', hint: '留空则表示未留痕', group: '措施后评分' },
  { key: 'detectionBefore', label: '措施后 D', hint: '留空则表示未留痕', group: '措施后评分' },
  { key: 'action', label: '建议的措施', hint: '可直接照做的对策', multiline: true, group: '措施' },
  { key: 'measureActual', label: '实际采取的措施', hint: '验证后回填，区别于建议措施', multiline: true, group: '措施' },
  { key: 'measureType', label: '措施类型', hint: '设计/材料/工艺/检测', options: MEASURE_TYPES, group: '措施' },
  { key: 'actionNo', label: '措施编号', hint: '可留空，如 A-01', group: '措施' },
  { key: 'actionCategory', label: '措施类别（预防/探测）', hint: '预防：降低发生度；探测：提高检出率', options: ACTION_CATEGORIES, group: '措施' },
  { key: 'actionPlanDate', label: '计划完成日期', hint: 'YYYY-MM-DD，发布前必填', group: '措施' },
  { key: 'actionDoneDate', label: '实际完成日期', hint: 'YYYY-MM-DD', group: '措施' },
  { key: 'actionCloseDate', label: '关闭日期', hint: 'YYYY-MM-DD', group: '措施' },
  { key: 'actionStatus', label: '措施状态', hint: '未开始 / 进行中 / 已完成 / 已关闭', options: ACTION_STATUSES, group: '措施' },
  { key: 'actionVerifyMethod', label: '验证方法', hint: '如 CAE 分析 / 台架试验 / 产线首件，可多行', multiline: true, group: '措施' },
  { key: 'actionVerifyResult', label: '验证结果', hint: '验证后回填结论，可多行', multiline: true, group: '措施' },
  { key: 'verificationStatus', label: '验证状态', hint: '未验证 / 已验证 / 已验证有效', options: VERIFY_STATUSES, group: '措施' },
  { key: 'designGuide', label: '设计规避', hint: '2~3 条可直接执行的设计动作，逐条换行', multiline: true, group: '措施' },
  { key: 'keywords', label: '关键词 / 同义词', hint: '便于检索，如 空滤器, 卡扣, 熔接痕', group: '管理' },
  { key: 'remark', label: '备注', multiline: true, group: '管理' },
  { key: 'owner', label: '责任人', group: '管理' },
  { key: 'recordDate', label: '记录时间', hint: 'YYYY-MM-DD', group: '管理' },
  { key: 'preparedBy', label: '编制', hint: '编写人姓名', group: '管理' },
  { key: 'reviewedBy', label: '审核', hint: '审核人姓名（发布时缺失只提示）', group: '管理' },
  { key: 'approvedBy', label: '批准', hint: '批准人姓名（发布时缺失只提示）', group: '管理' },
  { key: 'approvedAt', label: '批准日期', hint: 'YYYY-MM-DD', group: '管理' },
  { key: 'reviewDueAt', label: '下次复审日期', hint: 'YYYY-MM-DD，留空可按 AP 自动推算', group: '管理' },
  { key: 'reviewCycleDays', label: '复审周期（天）', hint: '如 365 / 90，字符串数字', group: '管理' },
  { key: 'lastReviewAt', label: '上次复审日期', hint: 'YYYY-MM-DD', group: '管理' },
  { key: 'sourceRef', label: '来源', hint: '项目 / 报告 / 标准 / 外部资料', group: '管理' },
  { key: 'attachment', label: '附件', hint: '附件路径或链接', group: '管理' },
  { key: 'version', label: '版本号', hint: '语义版本 Vx.y，草稿默认 V0.1，发布自动升 V1.0', group: '管理' },
  { key: 'sourceCode', label: '源编码', hint: '导入表「编码」列的外部编码，仅用于追溯', group: '管理' },
  { key: 'legacyCode', label: '历史编码', hint: '导入前的旧编码，仅用于追溯，不影响编号与文件名', group: '管理' },
  { key: 'supersededBy', label: '替代条目', hint: '作废时填写替代条目编码，可留空', group: '管理' },
];

/** 图片列（原 Excel 用 WPS 内嵌图片，无法直接取二进制，只保留「含图片」标记） */
export const FMEA_IMAGE_FIELDS: Array<{ key: FmeaDraftKey; label: string }> = [
  { key: 'failureModeImage', label: '失效模式图片' },
  { key: 'actionImage', label: '措施对策图片' },
];

/** 表头可映射的键：模型字段 + 「措施明细」复合列（复合列本身不是模型字段，解析后拆到多个字段） */
type FmeaHeaderKey = FmeaDraftKey | 'actionDetail';

/** 表头别名：按顺序匹配，长词/受控字段必须排在通用字段（措施、分类、时间）之前 */
const HEADER_ALIASES: Array<{ key: FmeaHeaderKey; re: RegExp }> = [
  // 「措施明细(措施号/内容/责任人/计划-实际/状态/验证结果/再评级AP)」是复合列，
  // 必须排在「措施号 / 验证结果 / 措施 / 状态」等通用别名之前，否则整列会被拆散误映射
  { key: 'actionDetail', re: /措施明细|整改明细/ },
  { key: 'actionImage', re: /措施.*图片|对策.*图片|整改.*图|示例图|示例/ },
  { key: 'failureModeImage', re: /失效模式.*图片|模式图|图片|照片/ },
  // 新增字段：日期与受控词必须排在通用「日期/时间/措施/类型」之前
  { key: 'approvedAt', re: /批准日期|批准时间|审批日期/ },
  { key: 'reviewCycleDays', re: /复审周期/ },
  { key: 'lastReviewAt', re: /上次复审|上次复审日期/ },
  { key: 'reviewDueAt', re: /下次复审|复审日期|复审时间|复审到期/ },
  { key: 'actionPlanDate', re: /计划完成|计划日期|计划完成日期/ },
  { key: 'actionDoneDate', re: /实际完成|完成日期/ },
  { key: 'actionCloseDate', re: /关闭日期/ },
  { key: 'actionStatus', re: /措施状态|整改状态/ },
  { key: 'actionVerifyMethod', re: /验证方法|验证方式|验证手段/ },
  { key: 'actionVerifyResult', re: /验证结果|验证结论/ },
  { key: 'actionNo', re: /措施编号|措施号|对策编号/ },
  { key: 'actionCategory', re: /措施类型.*预防|预防.*探测|措施类别|措施分类/ },
  { key: 'layer', re: /层级|分层/ },
  { key: 'entryType', re: /条目类型|FMEA\s*类型|^类型$/i },
  { key: 'status', re: /^状态$|条目状态/ },
  { key: 'version', re: /版本号|语义版本|^版本$/ },
  { key: 'supersededBy', re: /替代条目|替代编号|被替代|替代/ },
  { key: 'methodVersion', re: /方法版本|FMEA\s*版本|AIAG|VDA/i },
  { key: 'confidentiality', re: /密级|保密等级|保密级别/ },
  { key: 'scope', re: /适用范围|范围/ },
  { key: 'family', re: /产品族|工艺族|^族$|族码|族代码/ },
  { key: 'linkedProject', re: /关联项目|关联型号|关联产线|产线/ },
  { key: 'stage', re: /阶段/ },
  { key: 'preparedBy', re: /编制|编写人/ },
  { key: 'reviewedBy', re: /审核人|^审核$/ },
  { key: 'approvedBy', re: /批准人|^批准$/ },
  { key: 'sourceRef', re: /来源|出处|关联关系/ },
  { key: 'attachment', re: /附件|链接/ },
  { key: 'system', re: /系统|子系统/ },
  { key: 'productSubCategory', re: /产品小类|小类/ },
  { key: 'productCategory', re: /产品大类|大类/ },
  { key: 'title', re: /^标题$|条目名称|^名称$/ },
  // 「编码」是外部/源编码，必须先于 legacyCode 判定，且用锚定避免抢占「旧编码」「原因编码」
  { key: 'sourceCode', re: /^源编码$|^外部编码$|^编码$/ },
  { key: 'legacyCode', re: /旧编码|原编码|历史编码/ },
  { key: 'machine', re: /机种|机型|车型|产品名称|项目名称|产品/ },
  { key: 'part', re: /部件|零件|零部件|组件|总成/ },
  { key: 'material', re: /材料|材质|牌号/ },
  { key: 'failureCode', re: /失效模式编码|模式编码|F\s*编码/i },
  // 失效链号：同一 FMEA 条目的多条失效链（「失效链号」列），须先于「失效模式」类别名判定
  { key: 'chainNo', re: /失效链号|链号/ },
  { key: 'failureMode', re: /失效模式|故障模式|失效现象|失效表现/ },
  { key: 'failureCategory', re: /失效分类/ },
  { key: 'failureEffect', re: /失效后果|后果|影响/ },
  { key: 'failureCause', re: /失效起因|起因|机理|原因|根因/ },
  { key: 'causeCategory', re: /原因分类/ },
  { key: 'causeCode', re: /原因编码|原因细类|原因代码/ },
  { key: 'preventionControl', re: /预防控制|预防措施控制/ },
  { key: 'detectionControl', re: /探测控制|检测控制/ },
  { key: 'rationale', re: /评分依据|判定依据|S\/O\/D 依据/ },
  // 措施后评分 → 历史字段 *Before；措施前评分 → 主字段（severity 等）
  { key: 'severityBefore', re: /措施后.*S|后.*严重度|S.*后/i },
  { key: 'occurrenceBefore', re: /措施后.*O|后.*频度|O.*后/i },
  { key: 'detectionBefore', re: /措施后.*D|后.*探测度|D.*后/i },
  { key: 'severity', re: /措施前.*S|前.*严重度|S.*前|基准.*S|严重度|^S$/i },
  { key: 'occurrence', re: /措施前.*O|前.*频度|O.*前|基准.*O|频度|发生度|频次|^O$/i },
  { key: 'detection', re: /措施前.*D|前.*探测度|D.*前|基准.*D|探测度|^D$/i },
  { key: 'riskLevel', re: /风险等级|风险级别|^风险$/ },
  { key: 'measureActual', re: /实际.*措施|实际.*对策|落地.*措施|整改.*实际/i },
  { key: 'measureType', re: /措施类型/ },
  { key: 'verificationStatus', re: /验证状态/ },
  { key: 'conclusion', re: /一句话结论|结论/ },
  { key: 'designGuide', re: /设计规避|规避/ },
  { key: 'keywords', re: /关键词|同义词|标签/ },
  { key: 'action', re: /建议的措施|建议措施|措施|对策|整改/ },
  { key: 'remark', re: /备注|说明/ },
  { key: 'owner', re: /责任人|负责人|责任/ },
  { key: 'recordDate', re: /记录时间|日期|时间|RPN/i },
];

/** 空卡片 */
export function emptyFmeaDraft(): FmeaDraft {
  return {
    system: '',
    machine: '通用',
    part: '未分类',
    title: '',
    productCategory: '',
    productSubCategory: '',
    material: '',
    failureMode: '',
    failureCode: '',
    failureModeImage: '',
    failureEffect: '',
    failureCause: '',
    preventionControl: '',
    detectionControl: '',
    failureCategory: '',
    causeCategory: '',
    causeCode: '',
    riskLevel: '',
    apLevel: '',
    rpn: null,
    failureModeMaster: '',
    failureCauseMaster: '',
    failureEffectMaster: '',
    severity: '',
    occurrence: '',
    detection: '',
    rationale: '',
    severityBefore: '',
    occurrenceBefore: '',
    detectionBefore: '',
    action: '',
    measureActual: '',
    measureType: '',
    verificationStatus: '',
    designGuide: '',
    conclusion: '',
    keywords: '',
    actionImage: '',
    remark: '',
    owner: '',
    recordDate: '',
    layer: '案例层',
    entryType: '案例',
    methodVersion: '企业旧版',
    confidentiality: '内部',
    scope: '',
    family: '',
    linkedProject: '',
    stage: '',
    version: DEFAULT_FMEA_VERSION,
    supersededBy: '',
    legacyCode: '',
    sourceCode: '',
    chainNo: '',
    groupId: '',
    preparedBy: '',
    reviewedBy: '',
    approvedBy: '',
    approvedAt: '',
    reviewDueAt: '',
    reviewCycleDays: '',
    lastReviewAt: '',
    sourceRef: '',
    attachment: '',
    actionNo: '',
    actionCategory: '',
    actionPlanDate: '',
    actionDoneDate: '',
    actionCloseDate: '',
    actionStatus: '',
    actionVerifyMethod: '',
    actionVerifyResult: '',
    status: 'draft',
    statusHistory: [],
  };
}

/** WPS 内嵌图片公式 =DISPIMG("ID_xxx",1) → 统一标记，其余单元格保留原文 */
export function normalizeImageCell(value: string): string {
  const s = String(value || '').trim();
  if (!s) return '';
  if (/DISPIMG|_xlfn\.DISPIMG/i.test(s)) return '含图片';
  return s;
}

/** 判断图片字段是否存着 dataURL（操作者导入/粘贴的图片） */
export function isImageDataUrl(value: string): boolean {
  return /^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i.test(String(value || '').trim());
}

/** 判断图片字段是否为 Excel 内嵌图片标记（原表 DISPIMG 公式还原） */
export function isImagePlaceholder(value: string): boolean {
  return String(value || '').trim() === '含图片';
}

/** 失效分类关键词规则（按顺序命中，先具体后笼统） */
const CATEGORY_RULES: Array<[string, RegExp]> = [
  ['开裂', /开裂|裂纹|裂缝|龟裂|裂开/],
  ['断裂', /断裂|折断|脆断|断开|断裂/],
  ['变形', /变形|翘曲|收缩|扭曲|凹陷|翘起/],
  ['脱落', /脱落|脱出|松脱|掉落|分离|脱开|掉出/],
  ['泄漏', /泄漏|漏油|漏气|渗漏|泄露|渗油/],
  ['堵塞', /堵塞|阻塞|堵死|堵住/],
  ['异响', /异响|噪声|噪音|啸叫/],
  ['磨损', /磨损|磨耗|刮擦|拉伤/],
  ['外观', /喷霜|发白|色差|缩痕|飞边|毛刺|划伤|外观/],
  ['尺寸', /尺寸|超差|公差|间隙|面差/],
];

/** 按失效模式 / 后果 / 原因的文字判定失效分类 */
export function deriveFailureCategory(draft: FmeaDraft): string {
  if (draft.failureCategory) return draft.failureCategory;
  const text = [draft.failureMode, draft.failureEffect, draft.failureCause].join(' ');
  for (const [name, re] of CATEGORY_RULES) if (re.test(text)) return name;
  return '';
}

/** 按原因 / 措施文字判定原因分类 */
export function deriveCauseCategory(draft: FmeaDraft): string {
  if (draft.causeCategory) return draft.causeCategory;
  const text = [draft.failureCause, draft.action, draft.remark].join(' ');
  if (/材料|牌号|配方|收缩率|玻纤|助剂/.test(text)) return '材料';
  if (/模具|注塑|焊接|热板|超声|激光|工艺|熔接痕|浇口/.test(text)) return '工艺';
  if (/装配|拧紧|扭矩|定位|工装|夹具/.test(text)) return '装配';
  if (/误操作|使用不当|用户使用/.test(text)) return '使用';
  if (draft.failureCause) return '设计';
  return '';
}

/** S × O × D；任一项缺失返回 null */
export function fmeaRpn(rec: Pick<FmeaDraft, 'severity' | 'occurrence' | 'detection'>): number | null {
  const s = Number(rec.severity);
  const o = Number(rec.occurrence);
  const d = Number(rec.detection);
  if (![s, o, d].every((n) => Number.isInteger(n) && n >= 1 && n <= 10)) return null;
  return s * o * d;
}

/** 判断 *Before 字段（现语义为措施后评分）是否完整留痕 */
export function hasBeforeRatings(rec: Pick<FmeaDraft, 'severityBefore' | 'occurrenceBefore' | 'detectionBefore'>): boolean {
  return [rec.severityBefore, rec.occurrenceBefore, rec.detectionBefore].every((v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 10;
  });
}

/** 判断主字段 S/O/D（现语义为措施前评分）是否完整留痕 */
export function hasAfterRatings(rec: Pick<FmeaDraft, 'severity' | 'occurrence' | 'detection'>): boolean {
  return [rec.severity, rec.occurrence, rec.detection].every((v) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 && n <= 10;
  });
}

/** 比较两个 AP 字符串，返回 improve / same / regress */
export function apDelta(before: string, after: string): 'improve' | 'same' | 'regress' | 'unknown' {
  if (!before || !after) return 'unknown';
  const rank: Record<string, number> = { H: 0, M: 1, L: 2 }; // H 最紧急（rank 小）
  const b = rank[before];
  const a = rank[after];
  if (b == null || a == null) return 'unknown';
  if (a < b) return 'improve'; // 例如 H→M
  if (a > b) return 'regress'; // 例如 M→H（恶化，不应该发生）
  return 'same';
}

/**
 * 风险等级：有 S/O/D 时按 RPN 分级；历史案例没有评分时按后果定性判定，不臆造数字。
 * 定性规则：安全/法规/召回/批量失效 → 高；抱怨/返修/功能下降 → 中；外观/舒适性 → 低。
 */
/**
 * 风险等级推导：**AP 优先于 RPN 优先于关键词**。
 * 有 S/O/D → computeAp → AP H/M/L → 高/中/低
 * 无 AP 但有 RPN → 按阈值推
 * 都没有 → 后果/模式关键词兜底
 */
export function deriveRiskLevel(draft: FmeaDraft & { apLevel?: ApLevel | '' }): RiskLevel {
  // 1. AP 优先：有 AP 直接映射
  if (draft.apLevel === 'H') return '高';
  if (draft.apLevel === 'M') return '中';
  if (draft.apLevel === 'L') return '低';
  // 2. RPN 兜底（有 S/O/D 但没算 apLevel 时）
  const rpn = fmeaRpn(draft);
  if (rpn !== null) return rpn >= 100 ? '高' : rpn >= 40 ? '中' : '低';
  // 3. 关键词兜底（只有文本）
  const text = [draft.failureEffect, draft.failureMode, draft.remark, draft.conclusion].join(' ');
  if (/安全|法规|召回|人身|起火|冒烟|制动|转向|批量/.test(text)) return '高';
  if (/抱怨|返修|功能下降|异响|泄漏|漏油|开裂|断裂|变形|脱落/.test(text)) return '中';
  if (/外观|色差|喷霜|划伤|舒适|手感/.test(text)) return '低';
  return '中';
}

/**
 * 一键补全缺失的结构化字段（导入页用）。
 * 按 AP 优先原则推导：apLevel → riskLevel → conclusion → designGuide。
 * 只覆盖空值，不覆写用户已填。
 */
export function fillMissingStructured(draft: FmeaDraft): FmeaDraft {
  const out = { ...draft };
  // AP：有 S/O/D 且当前 apLevel 为空 → 自动算
  const hasSod = hasAfterRatings(draft);
  if (hasSod && !out.apLevel) {
    out.apLevel = computeAp(Number(out.severity), Number(out.occurrence), Number(out.detection));
  }
  // 风险等级：有 AP 按 AP，无 AP 按 RPN，无 RPN 按关键词
  if (!out.riskLevel) {
    out.riskLevel = deriveRiskLevel(out as typeof out & { apLevel?: ApLevel | '' });
  }
  // 一句话结论：空则推导
  if (!out.conclusion) out.conclusion = deriveConclusion(out);
  // 设计规避：空则推导
  if (!out.designGuide) out.designGuide = deriveDesignGuide(out);
  return out;
}

/**
 * 用标准词表重新归并一条记录的主词（失效模式 / 失效原因 / 失效后果）。
 * - 原文（failureMode 等）永不改写，只更新归并结果字段
 * - 只有匹配到标准主词且与现值不同才更新，匹配不到时保留原主词
 */
export function applyMasterVocabulary(rec: FmeaRecord): {
  record: FmeaRecord;
  changedFields: string[];
} {
  const mode = normalizeFailureMode(rec.failureMode);
  const cause = normalizeFailureCause(rec.failureCause);
  const effect = normalizeFailureEffect(rec.failureEffect);
  const updated: FmeaRecord = { ...rec };
  const changedFields: string[] = [];
  if (mode.master && mode.master !== rec.failureModeMaster) {
    updated.failureModeMaster = mode.master;
    changedFields.push('failureModeMaster');
  }
  if (cause.master && cause.master !== rec.failureCauseMaster) {
    updated.failureCauseMaster = cause.master;
    changedFields.push('failureCauseMaster');
  }
  if (effect.master && effect.master !== rec.failureEffectMaster) {
    updated.failureEffectMaster = effect.master;
    changedFields.push('failureEffectMaster');
  }
  return { record: changedFields.length ? updated : rec, changedFields };
}

/** 规范化风险等级：非法值退回空串 */
export function normalizeRiskLevel(value: unknown): RiskLevel {
  const s = String(value ?? '').trim();
  if (s === '高' || s === '中' || s === '低') return s;
  if (/high/i.test(s)) return '高';
  if (/mid|medium/i.test(s)) return '中';
  if (/low/i.test(s)) return '低';
  return '';
}

/** 一句话结论：≤40 字，优先取已填内容，否则由失效模式 + 后果压缩 */
export function deriveConclusion(draft: FmeaDraft): string {
  const given = String(draft.conclusion || '').replace(/\s+/g, ' ').trim();
  if (given) return given.length > 40 ? `${given.slice(0, 39)}…` : given;
  const mode = String(draft.failureMode || '').replace(/\s+/g, ' ').trim();
  const effect = String(draft.failureEffect || '').replace(/\s+/g, ' ').trim();
  const text = mode && effect ? `${mode}，${effect}` : mode || effect;
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/** 设计规避：优先取已填内容，否则把建议措施拆成最多 3 条 */
export function deriveDesignGuide(draft: FmeaDraft): string {
  const given = String(draft.designGuide || '').trim();
  if (given) return given;
  return String(draft.action || '')
    .split(/[\n；;。]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n');
}

/** 占位值：原表里的「填写示例 / 责任人填写 / 插入图片」等无效内容 */
const PLACEHOLDER_VALUE_RE =
  /^(填写示例|填写案例|填写|示例|插入图片|图片|文字描述|文字说明|示意图|责任人填写|待补充|待补图|待删|无|—|-|N\/A)$/i;

export function isPlaceholderValue(value: string): boolean {
  const s = String(value || '').trim();
  if (!s) return false;
  if (PLACEHOLDER_VALUE_RE.test(s)) return true;
  return /填写示例|填写案例|责任人填写|插入图片|文字描述|示意图|请删除本行/i.test(s);
}

/** R01：占位行/示例行不进入正式库 */
export function isPlaceholderDraft(draft: FmeaDraft): boolean {
  // 模板/标准/基础层条目只承载准则与骨架，允许缺失效模式且核心字段可只有一项
  const templateLike = draft.entryType === '模板' || draft.entryType === '标准' || draft.layer === '基础层';
  if (!draft.failureMode.trim() && !templateLike) return true;
  if (draft.failureMode.trim() && isPlaceholderValue(draft.failureMode)) return true;
  // 模板行往往只有标题/适用范围，没有机种、部件与失效链，按标题等字段判定即可
  const core = templateLike
    ? [draft.title, draft.failureMode, draft.failureEffect, draft.failureCause, draft.action, draft.scope, draft.machine, draft.part]
    : [
        draft.machine,
        draft.part,
        draft.material,
        draft.failureMode,
        draft.failureEffect,
        draft.failureCause,
        draft.action,
        draft.owner,
      ];
  return core.filter((v) => v.trim() && !isPlaceholderValue(v)).length < (templateLike ? 1 : 2);
}

/** R02：同机种 + 部件 + 失效模式 + 原因 视为重复案例 */
export function fmeaDedupeKey(draft: FmeaDraft): string {
  const norm = (s: string) => String(s || '').replace(/\s+/g, '').toLowerCase();
  return [draft.machine, draft.part, draft.failureMode, draft.failureCause].map(norm).join('|');
}

/**
 * 补齐结构化字段：产品编码、分类、风险、AP、标准词归并（不改动手工填写的内容）。
 * 方案要求：标准词表归并 + AIAG-VDA AP 优先于 RPN。
 */
export function applyStructuredDefaults(draft: FmeaDraft): FmeaDraft {
  const machine = String(draft.machine || '').trim() || '通用';
  const part = String(draft.part || '').trim() || '未分类';
  const product = classifyProduct(part || draft.system);

  // ① 标准词表归并（自动，不覆写原文）
  const fmN = normalizeFailureMode(draft.failureMode);
  const fcN = normalizeFailureCause(draft.failureCause);
  const feN = normalizeFailureEffect(draft.failureEffect);

  // ② AP / RPN 自动计算
  const s = Number(draft.severity);
  const o = Number(draft.occurrence);
  const d = Number(draft.detection);
  const sodValid = [s, o, d].every((n) => Number.isInteger(n) && n >= 1 && n <= 10);
  const apLevel: ApLevel | '' = sodValid ? computeAp(s, o, d) : '';
  const rpn = sodValid ? s * o * d : null;

  // ③ 风险等级：AP 优先（H→高, M→中, L→低），否则退回 RPN / 定性
  let riskLevel: RiskLevel = draft.riskLevel || '';
  if (apLevel === 'H') riskLevel = '高';
  else if (apLevel === 'M') riskLevel = '中';
  else if (apLevel === 'L') riskLevel = '低';
  else riskLevel = draft.riskLevel || deriveRiskLevel(draft);

  const merged: FmeaDraft = {
    ...draft,
    machine,
    part,
    productCategory: draft.productCategory || product.major,
    productSubCategory: draft.productSubCategory || (draft.productCategory ? '' : product.minor),
    failureModeMaster: draft.failureModeMaster || fmN.master || '',
    failureCauseMaster: draft.failureCauseMaster || fcN.master || '',
    failureEffectMaster: draft.failureEffectMaster || feN.master || '',
    failureCategory: draft.failureCategory || deriveFailureCategory(draft),
    failureCode: draft.failureCode || deriveFailureCode(draft),
    causeCategory: deriveCauseCategory(draft),
    causeCode: draft.causeCode || deriveCauseCode(draft),
    apLevel,
    rpn,
    riskLevel,
    conclusion: deriveConclusion(draft),
    designGuide: deriveDesignGuide(draft),
  };
  return merged;
}

/** 引用记录解析（旧记录没有该字段）：同一项目 + 相同说明视为重复引用，只保留最近一条 */
export function parseFmeaCitations(raw: unknown): FmeaCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: FmeaCitation[] = [];
  const seen = new Set<string>();
  // 倒序遍历：保留最近一次（后面的覆盖前面的），再反转回原顺序
  for (let i = raw.length - 1; i >= 0; i--) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const o = item as Partial<FmeaCitation>;
    const citation: FmeaCitation = {
      projectId: String(o.projectId || ''),
      projectName: String(o.projectName || ''),
      username: String(o.username || ''),
      displayName: String(o.displayName || ''),
      at: String(o.at || ''),
      note: String(o.note || '').trim(),
      version: String(o.version || '').trim(),
    };
    const key = `${citation.projectId}|${citation.note}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(citation);
  }
  return out;
}

/**
 * 追加一条引用记录：同一项目 + 相同说明视为重复引用，只保留一条（更新为最近一次），
 * 不同说明则分别保留，避免导出项目时出现重复的引用条目。
 */
export function addFmeaCitation(rec: FmeaRecord, citation: FmeaCitation): FmeaRecord {
  const next: FmeaCitation = { ...citation, note: (citation.note || '').trim() };
  const isSame = (c: FmeaCitation) =>
    c.projectId === next.projectId && (c.note || '').trim() === next.note;
  const rest = (rec.citations || []).filter((c) => !isSame(c));
  return { ...rec, citations: [...rest, next], updatedAt: new Date().toISOString() };
}

/** 常用同义词表（标准词 → 同义词/近义词） */
export const FMEA_SYNONYMS: Record<string, string[]> = {
  泄漏: ['漏油', '渗漏', '漏气', '泄露', '渗油'],
  开裂: ['裂纹', '断裂', '破裂', '裂开', '裂缝'],
  变形: ['翘曲', '收缩', '扭曲', '凹陷'],
  脱落: ['脱出', '松脱', '掉落', '分离', '脱开'],
  堵塞: ['阻塞', '堵死', '堵住'],
  异响: ['噪声', '噪音', '啸叫'],
  磨损: ['磨耗', '刮擦', '拉伤'],
  外观: ['喷霜', '发白', '划伤', '色差', '缩痕'],
};

/** 查询词扩展：输入同义词也能命中标准词，反之亦然 */
export function expandFmeaTerms(query: string): string[] {
  const parts = String(query || '')
    .toLowerCase()
    .split(/[\s,，、;；]+/)
    .filter(Boolean);
  const terms = new Set<string>();
  for (const part of parts) {
    terms.add(part);
    for (const [standard, list] of Object.entries(FMEA_SYNONYMS)) {
      if (part === standard || list.some((w) => part === w || part.includes(w) || w.includes(part))) {
        terms.add(standard);
        list.forEach((w) => terms.add(w));
      }
    }
  }
  return Array.from(terms);
}

/** 字段加权（越大越先命中）：标题/失效模式/主词权重最高 */
const SEARCH_FIELD_WEIGHTS: Array<[number, (rec: FmeaRecord) => string]> = [
  [9, (r) => r.failureModeMaster || ''],
  [8, (r) => r.failureMode],
  [6, (r) => r.keywords],
  [6, (r) => r.failureCauseMaster || ''],
  [5, (r) => r.failureCode],
  [4, (r) => r.part],
  [4, (r) => r.productSubCategory],
  [4, (r) => r.failureCategory],
  [4, (r) => r.failureEffectMaster || ''],
  [3, (r) => r.productCategory],
  [3, (r) => r.causeCode],
  [3, (r) => r.system],
  [3, (r) => r.conclusion],
  [3, (r) => r.failureCause],
  [2, (r) => r.material],
  [2, (r) => r.machine],
  [2, (r) => r.failureEffect],
  [2, (r) => r.action],
  [2, (r) => r.designGuide],
  [1, (r) => `${r.owner} ${r.remark}`],
];

/** 相关度评分 + 命中词（用于高亮）；空查询返回 0 */
export function scoreFmeaRecord(rec: FmeaRecord, query: string): { score: number; terms: string[] } {
  const terms = expandFmeaTerms(query);
  if (!terms.length) return { score: 0, terms: [] };
  const fields = SEARCH_FIELD_WEIGHTS.map(([w, get]) => [w, get(rec).toLowerCase()] as const);
  let score = 0;
  const matched: string[] = [];
  for (const term of terms) {
    let hit = false;
    for (const [w, text] of fields) {
      if (text.includes(term)) {
        score += w;
        hit = true;
      }
    }
    if (hit) matched.push(term);
  }
  return { score, terms: matched };
}

/** 相似案例的匹配维度及权重（权重按方案「同产品族 > 同失效编码 > 同 AP > 同材料/部件」排序） */
const SIMILARITY_WEIGHTS: Array<{
  key: keyof FmeaRecord | 'family' | 'minor';
  weight: number;
  label: string;
}> = [
  { key: 'family', weight: 12, label: '同产品族' },
  { key: 'failureCode', weight: 10, label: '同失效模式编码' },
  { key: 'minor', weight: 8, label: '同产品小类' },
  { key: 'apLevel', weight: 7, label: '同 AP 级别' },
  { key: 'causeCode', weight: 6, label: '同原因编码' },
  { key: 'part', weight: 5, label: '同部件名称' },
  { key: 'material', weight: 4, label: '同材料' },
  { key: 'failureCategory', weight: 4, label: '同失效分类' },
  { key: 'failureModeMaster', weight: 4, label: '同失效模式主词' },
  { key: 'system', weight: 2, label: '同系统' },
  { key: 'machine', weight: 1, label: '同机种' },
];

/** 计算两条案例的相似度分数 + 命中维度（用于可解释展示） */
export function similarityOf(a: FmeaRecord, b: FmeaRecord): { score: number; hits: string[] } {
  const hits: string[] = [];
  let score = 0;
  for (const dim of SIMILARITY_WEIGHTS) {
    let av: string;
    let bv: string;
    if (dim.key === 'family') {
      av = familyOfId(a.id);
      bv = familyOfId(b.id);
      // 旧格式 FM-年份-序号 familyOfId 返回 'U'，产品大类字段兜底
      if (av === 'U' && a.productCategory) av = classCode(a.productCategory) || av;
      if (bv === 'U' && b.productCategory) bv = classCode(b.productCategory) || bv;
    } else if (dim.key === 'minor') {
      av = partOfId(a.id);
      bv = partOfId(b.id);
      if (av === 'U' && a.productSubCategory) av = classCode(a.productSubCategory) || av;
      if (bv === 'U' && b.productSubCategory) bv = classCode(b.productSubCategory) || bv;
    } else {
      av = String(((a as unknown as Record<string, unknown>)[dim.key as string]) || '').trim();
      bv = String(((b as unknown as Record<string, unknown>)[dim.key as string]) || '').trim();
    }
    if (av && bv && av === bv) {
      score += dim.weight;
      hits.push(dim.label);
    }
  }
  return { score, hits };
}

/** 导入后迁移提示清单的分析结果 */
export interface FmeaImportAnalysis {
  /** 本次解析的总行数 */
  totalRows: number;
  /** 解析时跳过的行数（空行 / 示例行 / 小节标题） */
  skippedRows: number;
  /** 缺 S/O/D 至少一项（无法自动算 AP） */
  missingRatings: number;
  /** 未匹配产品族（归入 'U 未分类' 桶） */
  unclassifiedFamily: number;
  /** 未匹配产品小类（归入 XX 兜底桶） */
  unclassifiedMinor: number;
  /** 失效模式原文未能归并到标准主词表（failureModeMaster === ''） */
  unmergedModeMaster: number;
  /** 失效原因原文未能归并到标准主词表 */
  unmergedCauseMaster: number;
  /** 失效后果原文未能归并到标准主词表 */
  unmergedEffectMaster: number;
  /** 缺风险等级（留空但后果可推导 → 会自动填） */
  missingRiskLevel: number;
  /** 缺建议措施（留空） */
  missingAction: number;
  /** 缺责任部门/责任人 */
  missingOwner: number;
  /** 缺记录时间 */
  missingDate: number;
  /** 失效链组数（同一源编码 / 历史编码的多条失效链归为一组，未归组的每条一组） */
  chainGroups: number;
  /** 失效链数（= 数据行数） */
  chainCount: number;
  /** 产品族分布（产品大类 → 数量） */
  familyBreakdown: Array<{ major: string; count: number }>;
  /** 严重问题行的明细（前 20 行） */
  issues: Array<{
    rowNumber: number;
    sourceSheet: string;
    failureMode: string;
    issues: string[];
  }>;
}

/** 对解析后的 FMEA 行做一次扫描分析，给用户生成迁移提示清单 */
export function analyzeImportedRecords(
  rows: FmeaParsedRow[],
  skipped = 0,
): FmeaImportAnalysis {
  const totalRows = rows.length;
  let missingRatings = 0;
  let unclassifiedFamily = 0;
  let unclassifiedMinor = 0;
  let unmergedModeMaster = 0;
  let unmergedCauseMaster = 0;
  let unmergedEffectMaster = 0;
  let missingRiskLevel = 0;
  let missingAction = 0;
  let missingOwner = 0;
  let missingDate = 0;
  const familyCount = new Map<string, number>();
  const issues: FmeaImportAnalysis['issues'] = [];
  /** 失效链归组：组键集合（未填归组键的行各自成组） */
  const chainGroupKeys = new Set<string>();

  for (const r of rows) {
    const d = r.draft;
    const rowIssues: string[] = [];

    // 1. 产品族 / 小类匹配
    const cls = classifyProduct((d.part || d.system || '').trim());
    if (cls.major === 'U 未分类') {
      unclassifiedFamily++;
      rowIssues.push('产品族未匹配');
    }
    // 小类未匹配 = minor 以 XX 结尾
    const minorCode = cls.minor.match(/^([A-J])\d{2}/);
    if (!minorCode && cls.major !== 'U 未分类') {
      unclassifiedMinor++;
      rowIssues.push('产品小类未匹配');
    }
    // 产品族分布
    const famKey = cls.major || 'U 未分类';
    familyCount.set(famKey, (familyCount.get(famKey) || 0) + 1);

    // 2. S/O/D 评分
    const hasS = /^[1-9]$|^10$/.test(String(d.severity || '').trim());
    const hasO = /^[1-9]$|^10$/.test(String(d.occurrence || '').trim());
    const hasD = /^[1-9]$|^10$/.test(String(d.detection || '').trim());
    if (!hasS || !hasO || !hasD) {
      missingRatings++;
      const missing = [!hasS && 'S', !hasO && 'O', !hasD && 'D'].filter(Boolean).join('/');
      rowIssues.push(`缺 ${missing} 评分`);
    }

    // 3. 标准词表归并（master 字段已在 parse 阶段自动填充）
    if (!d.failureModeMaster) {
      unmergedModeMaster++;
      rowIssues.push('失效模式未归并');
    }
    if (!d.failureCauseMaster) {
      unmergedCauseMaster++;
      rowIssues.push('失效原因未归并');
    }
    if (!d.failureEffectMaster) {
      unmergedEffectMaster++;
    }

    // 4. 其他可选字段缺失
    if (!d.riskLevel) missingRiskLevel++;
    if (!d.action) {
      missingAction++;
      rowIssues.push('缺建议措施');
    }
    if (!d.owner) {
      missingOwner++;
    }
    if (!d.recordDate) missingDate++;

    // 5. 失效链归组：同一组键的多条链合并为一组，未归组时按来源工作表 + 行号单独成组
    chainGroupKeys.add(String(d.groupId || '').trim() || `#${r.sourceSheet}:${r.rowNumber}`);

    if (rowIssues.length && issues.length < 20) {
      issues.push({
        rowNumber: r.rowNumber,
        sourceSheet: r.sourceSheet,
        failureMode: d.failureMode || '(无失效模式)',
        issues: rowIssues,
      });
    }
  }

  const familyBreakdown = Array.from(familyCount.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([major, count]) => ({ major, count }));

  return {
    totalRows,
    skippedRows: skipped,
    missingRatings,
    unclassifiedFamily,
    unclassifiedMinor,
    unmergedModeMaster,
    unmergedCauseMaster,
    unmergedEffectMaster,
    missingRiskLevel,
    missingAction,
    missingOwner,
    missingDate,
    chainGroups: chainGroupKeys.size,
    chainCount: totalRows,
    familyBreakdown,
    issues,
  };
}

/**
 * 相似案例：按多维度权重融合排序（产品族 > 失效编码 > AP > 部件/材料/分类 …）。
 * 返回的每条案例携带 hits 列表，UI 可直接展示命中的相似原因。
 */
export function similarFmeaRecords(
  rec: FmeaRecord,
  list: FmeaRecord[],
  limit = 5,
): Array<{ record: FmeaRecord; score: number; hits: string[] }> {
  return list
    .filter((x) => x.id !== rec.id)
    .map((x) => ({ x, ...similarityOf(rec, x) }))
    .filter((p) => p.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // 同分时让 AP 级别更紧急的排前面（H > M > L）
      const apRank: Record<string, number> = { H: 0, M: 1, L: 2 };
      const ar = apRank[b.x.apLevel || ''] ?? 3;
      const br = apRank[a.x.apLevel || ''] ?? 3;
      if (ar !== br) return ar - br;
      return b.x.id.localeCompare(a.x.id);
    })
    .slice(0, limit)
    .map((p) => ({ record: p.x, score: p.score, hits: p.hits }));
}

/** 清洗单元格：去首尾空白，压缩连续空格（保留换行，便于阅读长文本） */
function cleanCell(value: unknown): string {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .trim();
}

/** Excel 序列号日期 → YYYY-MM-DD（1900 日期系统） */
function excelSerialToDate(n: number): string | null {
  if (!Number.isFinite(n) || n <= 0 || n > 60000) return null;
  const ms = Math.round((n - 25569) * 86400000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** 规范化记录时间：支持 2026-3-5 / 2026.3.5 / 2026/3/5 / 2026年3月 / Excel 序列号 */
export function normalizeRecordDate(value: string | number): string {
  if (typeof value === 'number') return excelSerialToDate(value) || '';
  const s = String(value || '').trim();
  if (!s) return '';
  if (/^\d{5}$/.test(s)) {
    const d = excelSerialToDate(Number(s));
    if (d) return d;
  }
  const m = s.match(/(\d{4})\s*[年./\-]\s*(\d{1,2})(?:\s*[月./\-]\s*(\d{1,2}))?/);
  if (m) {
    const y = m[1];
    const mo = String(Number(m[2])).padStart(2, '0');
    const day = m[3] ? String(Number(m[3])).padStart(2, '0') : '';
    return day ? `${y}-${mo}-${day}` : `${y}-${mo}`;
  }
  return s;
}

/** 从记录时间取年份（取不到用当前年） */
export function yearFromDate(text: string, now = new Date()): number {
  const m = String(text || '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : now.getFullYear();
}

/**
 * 编号用年份：记录时间优先；旧表没有记录时间时按工作表名（如 2025年）取年份。
 * 这样历年案例的编号仍然是 FM-2025-xxx，而不是全部落到导入当年。
 */
export function recordYearForId(recordDate: string, sourceSheet = '', now = new Date()): number {
  const m = String(recordDate || '').match(/(19|20)\d{2}/);
  if (m) return Number(m[0]);
  const s = String(sourceSheet || '').match(/(19|20)\d{2}/);
  if (s) return Number(s[0]);
  return now.getFullYear();
}

/** 判定表头行：至少命中 3 个已知列名，且包含「失效模式」相关列 */
function findHeaderRow(rows: string[][]): number {
  const limit = Math.min(rows.length, 12);
  for (let r = 0; r < limit; r++) {
    const cells = rows[r] || [];
    let hit = 0;
    let hasMode = false;
    for (const cell of cells) {
      if (!cell) continue;
      const matched = HEADER_ALIASES.find((a) => a.re.test(cell));
      if (matched) {
        hit++;
        if (matched.key === 'failureMode') hasMode = true;
      }
    }
    if (hit >= 3 && hasMode) return r;
  }
  return -1;
}

export interface FmeaParsedRow {
  draft: FmeaDraft;
  sourceSheet: string;
  rowNumber: number;
}

export interface FmeaParseResult {
  rows: FmeaParsedRow[];
  warnings: string[];
  skipped: number;
}

/** 小节标题 / 填写示例行：只占一个单元格，或以「示例」开头 */
function isNonDataRow(cells: string[]): boolean {
  const filled = cells.filter(Boolean);
  if (!filled.length) return true;
  if (filled.length === 1) return true;
  const joined = filled.join(' ');
  if (/填写示例|请删除本行|^示例[：:]|^注[：:]/.test(joined)) return true;
  if (/^(年|季度|月份)/.test(filled[0]) && filled.length <= 2) return true;
  return false;
}

/**
 * 解析二维数组（CSV / Excel 共用）。
 * 自动定位表头行，跳过小节标题、填写示例与空行。
 */
export function parseFmeaRows(rows: string[][], sourceSheet = ''): FmeaParseResult {
  const clean = (rows || []).map((r) => (r || []).map(cleanCell));
  const headerIdx = findHeaderRow(clean);
  if (headerIdx < 0) {
    return { rows: [], warnings: ['未找到表头行（需包含「机种名称、部件名称、失效模式」等列）'], skipped: 0 };
  }
  const header = clean[headerIdx];
  const map: Partial<Record<FmeaHeaderKey, number>> = {};
  header.forEach((h, i) => {
    if (!h) return;
    for (const a of HEADER_ALIASES) {
      if (map[a.key] == null && a.re.test(h)) {
        map[a.key] = i;
        break;
      }
    }
  });
  // 「编码」列：仅在没有「旧编码」列时按历史编码承接，避免把内部编码误当成编号 id
  if (map.legacyCode == null) {
    const codeIdx = header.findIndex((h) => /^编码$/.test(h));
    if (codeIdx >= 0) map.legacyCode = codeIdx;
  }
  if (map.failureMode == null) {
    return { rows: [], warnings: ['表头缺少「潜在的失效模式」列'], skipped: 0 };
  }

  const out: FmeaParsedRow[] = [];
  const warnings: string[] = [];
  let skipped = 0;
  const seen = new Set<string>();
  const unknownStatuses = new Set<string>();
  let duplicates = 0;
  for (let r = headerIdx + 1; r < clean.length; r++) {
    const cells = clean[r];
    if (isNonDataRow(cells)) {
      skipped++;
      continue;
    }
    const get = (k: FmeaHeaderKey): string => {
      const idx = map[k];
      return idx == null ? '' : cells[idx] || '';
    };
    // 「措施明细」复合列：拆出措施号/内容/责任人/计划-实际/状态/验证结果，作为空字段的兜底
    const detail = parseActionDetail(get('actionDetail'));
    const rawStatus = get('status');
    const status = normalizeFmeaStatusValue(rawStatus);
    if (rawStatus && !status) unknownStatuses.add(rawStatus);
    const built: FmeaDraft = {
      system: get('system'),
      machine: get('machine'),
      part: get('part'),
      title: get('title'),
      productCategory: get('productCategory'),
      productSubCategory: get('productSubCategory'),
      material: get('material'),
      failureMode: get('failureMode'),
      failureCode: get('failureCode'),
      failureModeImage: normalizeImageCell(get('failureModeImage')),
      failureEffect: get('failureEffect'),
      failureCause: get('failureCause'),
      preventionControl: get('preventionControl'),
      detectionControl: get('detectionControl'),
      failureCategory: get('failureCategory'),
      causeCategory: get('causeCategory'),
      causeCode: get('causeCode'),
      apLevel: '',
      rpn: null,
      failureModeMaster: '',
      failureCauseMaster: '',
      failureEffectMaster: '',
      riskLevel: normalizeRiskLevel(get('riskLevel')),
      severity: get('severity'),
      occurrence: get('occurrence'),
      detection: get('detection'),
      rationale: get('rationale'),
      severityBefore: get('severityBefore'),
      occurrenceBefore: get('occurrenceBefore'),
      detectionBefore: get('detectionBefore'),
      action: get('action') || detail.action,
      measureActual: get('measureActual'),
      measureType: get('measureType'),
      verificationStatus: get('verificationStatus'),
      designGuide: get('designGuide'),
      conclusion: get('conclusion'),
      keywords: get('keywords'),
      actionImage: normalizeImageCell(get('actionImage')),
      remark: get('remark'),
      owner: get('owner') || detail.owner,
      recordDate: normalizeRecordDate(get('recordDate')),
      layer: normalizeLayer(get('layer')),
      entryType: normalizeEntryType(get('entryType')),
      methodVersion: normalizeMethodVersion(get('methodVersion')),
      confidentiality: normalizeConfidentiality(get('confidentiality')),
      scope: get('scope'),
      family: get('family'),
      linkedProject: get('linkedProject'),
      stage: get('stage'),
      version: normalizeFmeaVersion(get('version')) || DEFAULT_FMEA_VERSION,
      supersededBy: get('supersededBy'),
      legacyCode: get('legacyCode'),
      sourceCode: get('sourceCode'),
      chainNo: get('chainNo'),
      groupId: '',
      preparedBy: get('preparedBy'),
      reviewedBy: get('reviewedBy'),
      approvedBy: get('approvedBy'),
      approvedAt: normalizeRecordDate(get('approvedAt')),
      reviewDueAt: normalizeRecordDate(get('reviewDueAt')),
      reviewCycleDays: get('reviewCycleDays'),
      lastReviewAt: normalizeRecordDate(get('lastReviewAt')),
      sourceRef: get('sourceRef'),
      attachment: get('attachment'),
      actionNo: get('actionNo') || detail.actionNo,
      actionCategory: normalizeActionCategory(get('actionCategory')),
      actionPlanDate: normalizeRecordDate(get('actionPlanDate')) || detail.actionPlanDate,
      actionDoneDate: normalizeRecordDate(get('actionDoneDate')) || detail.actionDoneDate,
      actionCloseDate: normalizeRecordDate(get('actionCloseDate')),
      actionStatus: normalizeActionStatus(get('actionStatus')) || detail.actionStatus,
      actionVerifyMethod: get('actionVerifyMethod'),
      actionVerifyResult: get('actionVerifyResult') || detail.actionVerifyResult,
      status: status || 'draft',
      statusHistory: [],
    };
    // R01：示例/占位行不入库；缺失效模式同样跳过
    // R01：示例/占位行不入库；模板/标准条目允许缺失效模式（只承载准则与骨架）
    const isTemplateLike = built.entryType === '模板' || built.entryType === '标准' || built.layer === '基础层';
    if ((!isTemplateLike && !built.failureMode) || isPlaceholderDraft(built)) {
      skipped++;
      continue;
    }
    const draft = applyStructuredDefaults(built);
    // R02：同机种 + 部件 + 失效模式 + 原因 视为重复案例
    const key = fmeaDedupeKey(draft);
    if (seen.has(key)) {
      duplicates++;
      skipped++;
      continue;
    }
    seen.add(key);
    out.push({ draft, sourceSheet, rowNumber: r + 1 });
  }
  // 失效链归组：同一源编码（无则历史编码）的多行属于同一条目，共用归组键；
  // 表内有「失效链号」列时沿用表内值，缺省按出现顺序补 1..n。
  const groups = new Map<string, FmeaDraft[]>();
  for (const { draft } of out) {
    const groupKey = String(draft.sourceCode || draft.legacyCode || '').trim();
    if (!groupKey) continue;
    draft.groupId = groupKey;
    const list = groups.get(groupKey);
    if (list) list.push(draft);
    else groups.set(groupKey, [draft]);
  }
  for (const list of groups.values()) {
    list.forEach((draft, i) => {
      if (!String(draft.chainNo || '').trim()) draft.chainNo = String(i + 1);
    });
  }
  if (duplicates > 0) warnings.push(`合并 ${duplicates} 条重复案例（同机种+部件+失效模式+原因）`);
  if (unknownStatuses.size > 0) {
    warnings.push(`状态「${[...unknownStatuses].join('、')}」无法识别，按草稿（draft）处理`);
  }
  return { rows: out, warnings, skipped };
}

/** 拆分一行 CSV：支持双引号包裹与 "" 转义 */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',' || ch === '\t') {
      cells.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur);
  return cells;
}

/** 按记录拆分整段 CSV 文本：只在引号外遇到 \r\n / \n / \r 时切行，引号内的换行属于单元格内容 */
function splitCsvRecords(text: string): string[] {
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  const records: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"') {
      if (quoted && src[i + 1] === '"') {
        // "" 转义：原样保留两个引号，交给 splitCsvLine 处理
        cur += '""';
        i++;
      } else {
        quoted = !quoted;
        cur += ch;
      }
      continue;
    }
    if (!quoted && (ch === '\r' || ch === '\n')) {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      records.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  records.push(cur);
  return records;
}

/** 解析 CSV（表头映射，一行一张卡片）；引号内的换行不会被拆行 */
export function parseFmeaCsv(text: string): FmeaParseResult {
  const rows = splitCsvRecords(text)
    .map(splitCsvLine)
    // 导出水印行以 # 开头，回导时跳过（水印由导出功能追加）
    .filter((cells) => !String(cells[0] || '').trim().startsWith('#'));
  return parseFmeaRows(rows, 'CSV');
}

/** 解析 Excel：合并所有工作表（跳过 WPS 图片索引表） */
export async function parseFmeaXlsx(file: File | ArrayBuffer): Promise<FmeaParseResult> {
  const data = file instanceof File ? await file.arrayBuffer() : file;
  const XLSX = await import('xlsx');
  const wb = XLSX.read(data, { type: 'array' });
  const merged: FmeaParsedRow[] = [];
  const warnings: string[] = [];
  let skipped = 0;
  for (const name of wb.SheetNames) {
    if (/CellImg|Reserved|图片索引/i.test(name)) continue;
    const ws = wb.Sheets[name];
    if (!ws) continue;
    const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: '' });
    const rows = raw.map((r) => (r || []).map((c) => cleanCell(c)));
    const res = parseFmeaRows(rows, name);
    if (res.warnings.length) warnings.push(`${name}：${res.warnings[0]}`);
    merged.push(...res.rows);
    skipped += res.skipped;
  }
  return { rows: merged, warnings, skipped };
}

export interface FmeaIssue {
  field: string;
  level: 'error' | 'warning';
  message: string;
}

export interface FmeaValidation {
  issues: FmeaIssue[];
  errors: FmeaIssue[];
  warnings: FmeaIssue[];
}

/** 校验：失效模式与建议措施必填，其余缺项只提示；模板/标准条目改为要求条目标题 */
export function validateFmeaDraft(draft: FmeaDraft): FmeaValidation {
  const issues: FmeaIssue[] = [];
  const req = (key: FmeaDraftKey, label: string) => {
    if (!String(draft[key] || '').trim()) issues.push({ field: key, level: 'error', message: `${label}不能为空` });
  };
  // 模板 / 标准 / 基础层条目只承载准则与骨架，没有具体失效链，不按失效模式与措施卡入库
  const templateLike = draft.entryType === '模板' || draft.entryType === '标准' || draft.layer === '基础层';
  if (templateLike) {
    req('title', '条目标题');
  } else {
    req('failureMode', '潜在的失效模式');
    req('action', '建议的措施');
  }

  const warn = (key: FmeaDraftKey, label: string) => {
    if (!String(draft[key] || '').trim()) issues.push({ field: key, level: 'warning', message: `${label}为空，检索时不易被找到` });
  };
  warn('machine', '机种名称');
  warn('part', '部件名称');
  warn('failureEffect', '失效后果');
  warn('failureCause', '失效起因/机理');
  if (draft.recordDate && !/^\d{4}(-\d{2})?(-\d{2})?$/.test(draft.recordDate)) {
    issues.push({ field: 'recordDate', level: 'warning', message: '记录时间格式建议为 YYYY-MM-DD' });
  }
  // 版本号：留空按默认 V0.1 处理；填了非法值才拦截保存
  if (String(draft.version || '').trim() && !isValidFmeaVersion(draft.version)) {
    issues.push({ field: 'version', level: 'error', message: `版本号格式不合法（${draft.version}），应形如 V1.0` });
  }
  return {
    issues,
    errors: issues.filter((i) => i.level === 'error'),
    warnings: issues.filter((i) => i.level === 'warning'),
  };
}

/* ============ P0：字段规范化 / 复审到期与措施逾期 / 发布前校验 ============ */

/** 层级：非法值退回默认「案例层」 */
export function normalizeLayer(value: unknown): FmeaLayer {
  const s = String(value ?? '').trim();
  return (FMEA_LAYERS as string[]).includes(s) ? (s as FmeaLayer) : '案例层';
}

/** 条目类型：非法值退回默认「案例」 */
export function normalizeEntryType(value: unknown): FmeaEntryType {
  const s = String(value ?? '').trim();
  if ((FMEA_ENTRY_TYPES as string[]).includes(s)) return s as FmeaEntryType;
  const upper = s.toUpperCase();
  if (upper === 'DFMEA' || upper === 'PFMEA' || upper === 'FMEA-MSR' || upper === 'FMECA') {
    return upper as FmeaEntryType;
  }
  // 历史表格常见写法：模板/准则、标准/规范、失效案例
  if (/模板|准则/.test(s)) return '模板';
  if (/标准|规范/.test(s)) return '标准';
  if (/案例/.test(s)) return '案例';
  return '案例';
}

/** 方法版本：非法值退回默认「企业旧版」 */
export function normalizeMethodVersion(value: unknown): FmeaMethodVersion {
  const s = String(value ?? '').trim();
  if ((FMEA_METHOD_VERSIONS as string[]).includes(s)) return s as FmeaMethodVersion;
  if (/第五版|5th|VDA\s*2019|AIAG.*VDA/i.test(s)) return 'AIAG&VDA 第五版';
  if (/第四版|4th/i.test(s)) return 'AIAG 第四版';
  return '企业旧版';
}

/** 密级：非法值退回默认「内部」 */
export function normalizeConfidentiality(value: unknown): FmeaConfidentiality {
  const s = String(value ?? '').trim();
  if ((FMEA_CONFIDENTIALITIES as string[]).includes(s)) return s as FmeaConfidentiality;
  if (/公开|public/i.test(s)) return '公开';
  if (/机密|secret/i.test(s)) return '机密';
  if (/秘密|confidential/i.test(s)) return '秘密';
  return '内部';
}

/** 措施类别：非法值退回空串 */
export function normalizeActionCategory(value: unknown): FmeaActionCategory {
  const s = String(value ?? '').trim();
  if (s === '预防' || /prevent/i.test(s)) return '预防';
  if (s === '探测' || /detect/i.test(s)) return '探测';
  return '';
}

/** 措施状态：非法值退回空串 */
export function normalizeActionStatus(value: unknown): FmeaActionStatus {
  const s = String(value ?? '').trim();
  return (ACTION_STATUSES as string[]).includes(s) ? (s as FmeaActionStatus) : '';
}

/**
 * 条目状态：中文（草稿 / 评审中 / 已发布 / 应用中 / 待复审 / 已修订 / 已作废 / 已归档）
 * → 受控状态；空串或无法识别返回空串（由调用方退回 draft 并给警告）。
 */
export function normalizeFmeaStatusValue(value: unknown): FmeaStatus | '' {
  const s = String(value ?? '').trim();
  if (!s) return '';
  if ((FMEA_STATUS_ORDER as string[]).includes(s)) return s as FmeaStatus;
  if (/归档/.test(s)) return 'archived';
  if (/作废/.test(s)) return 'voided';
  if (/已修订|修订中/.test(s)) return 'revised';
  if (/待复审/.test(s)) return 'reviewDue';
  if (/应用中|应用|使用中/.test(s)) return 'applied';
  if (/已发布|发布/.test(s)) return 'published';
  if (/评审|审核中/.test(s)) return 'review';
  if (/草稿|编制中/.test(s)) return 'draft';
  return '';
}

/** 「措施明细」复合列的解析结果（不是模型字段，解析后拆到多个措施字段） */
export interface FmeaActionDetail {
  actionNo: string; // 措施号
  action: string; // 措施内容
  owner: string; // 责任人
  actionPlanDate: string; // 计划完成日期 YYYY-MM-DD
  actionDoneDate: string; // 实际完成日期 YYYY-MM-DD
  actionStatus: FmeaActionStatus; // 措施状态（受控值）
  actionVerifyResult: string; // 验证结果
  note: string; // 再评级 AP 及其余段（仅留痕，不写入其它字段）
}

/** 复合列里的日期：只保留 YYYY-MM-DD，「未完成 / — / 空」→ 空串 */
function detailDate(seg: string): string {
  return isoDateOnly(normalizeRecordDate(seg));
}

/**
 * 复合列里的措施状态：逾期 → 进行中（保持未闭环，便于 isActionOverdue 统计），
 * 已验证 → 已完成，其余受控值原样。
 */
function detailStatus(seg: string): FmeaActionStatus {
  const s = seg.trim();
  if (!s) return '';
  if (/已关闭|关闭/.test(s)) return '已关闭';
  if (/逾期/.test(s)) return '进行中';
  if (/进行中|实施中/.test(s)) return '进行中';
  if (/未开始|未启动/.test(s)) return '未开始';
  if (/已完成|完成|已验证/.test(s)) return '已完成';
  return '';
}

/**
 * 解析「措施明细(措施号/内容/责任人/计划-实际/状态/验证结果/再评级AP)」复合列。
 * 按 `/` 拆段，段数不足时缺的字段留空（不报错）；多余的段（如并列多条措施）
 * 只并入 note，避免写坏其它字段。计划-实际支持
 * `2027-01-15~未完成` / `2026-11-30~2026-11-20` / `2027-01-15` 三种写法。
 */
export function parseActionDetail(text: string): FmeaActionDetail {
  const empty: FmeaActionDetail = {
    actionNo: '',
    action: '',
    owner: '',
    actionPlanDate: '',
    actionDoneDate: '',
    actionStatus: '',
    actionVerifyResult: '',
    note: '',
  };
  const raw = String(text ?? '').trim();
  if (!raw) return empty;
  const segs = raw.split(/[\/／]/).map((s) => s.trim());
  const pick = (i: number): string => (i < segs.length ? segs[i] : '');
  const planActual = pick(3).split(/[~～]/).map((s) => s.trim());
  return {
    ...empty,
    actionNo: pick(0),
    action: pick(1),
    owner: pick(2),
    actionPlanDate: detailDate(planActual[0] || ''),
    actionDoneDate: detailDate(planActual[1] || ''),
    actionStatus: detailStatus(pick(4)),
    actionVerifyResult: pick(5),
    note: segs.slice(6).filter(Boolean).join(' / '),
  };
}

/** 取 YYYY-MM-DD 部分，识别不了返回空串 */
function isoDateOnly(value: unknown): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value ?? '').trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/** 复审到期：复审日期非空且已到/已过今天，且不在作废/归档状态 */
export function isReviewDue(
  record: Pick<FmeaRecord, 'reviewDueAt' | 'status'>,
  todayISO: string,
): boolean {
  const due = isoDateOnly(record.reviewDueAt);
  const today = isoDateOnly(todayISO);
  if (!due || !today) return false;
  if (record.status === 'voided' || record.status === 'archived') return false;
  return due <= today;
}

/** 措施逾期：计划完成日期已过今天，且措施状态未完成/未关闭 */
export function isActionOverdue(
  record: Pick<FmeaRecord, 'actionPlanDate' | 'actionStatus'>,
  todayISO: string,
): boolean {
  const plan = isoDateOnly(record.actionPlanDate);
  const today = isoDateOnly(todayISO);
  if (!plan || !today) return false;
  if (record.actionStatus === '已完成' || record.actionStatus === '已关闭') return false;
  return plan < today;
}

/**
 * 复审矩阵（《FMEA 库建立策略》7.4 表 7-3）：层级基础周期（月）。
 * 基础层 / 家族层 / 案例层「每年至少 1 次」；项目层在研随阶段门更新，取半年。
 */
export const REVIEW_BASE_MONTHS: Record<FmeaLayer, number> = {
  基础层: 12,
  家族层: 12,
  项目层: 6,
  案例层: 12,
};

/** 复审矩阵：AP 覆盖周期（月）——H 每季度重点跟踪、M 年度、L 两年 */
export const REVIEW_AP_MONTHS: Record<ApLevel, number> = { H: 3, M: 12, L: 24 };

/** 层级缺失时的兜底周期（月） */
const REVIEW_FALLBACK_MONTHS = 12;

/**
 * 复审矩阵：建议复审周期（月）= min(层级基础周期, AP 覆盖周期)。
 * 层级或 AP 无法识别时按兜底周期处理，保证任何条目都有明确的复审节奏。
 */
export function reviewCycleMonths(ap: ApLevel | '', layer?: FmeaLayer | string): number {
  const base = (REVIEW_BASE_MONTHS as Record<string, number | undefined>)[String(layer ?? '')];
  const baseMonths = base && base > 0 ? base : REVIEW_FALLBACK_MONTHS;
  const apMonths = ap ? (REVIEW_AP_MONTHS as Record<string, number | undefined>)[ap] : undefined;
  return apMonths && apMonths > 0 ? Math.min(baseMonths, apMonths) : baseMonths;
}

/** 自然月加法（月末对齐）：2026-01-31 + 1 月 = 2026-02-28 */
function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, lastDay));
  return target.toISOString().slice(0, 10);
}

/**
 * 按复审矩阵推算下次复审日期：min(层级基础周期, AP 覆盖周期)，按自然月加、月末对齐。
 * 兼容旧调用 suggestReviewDueAt(ap, fromISO)（第二参是日期时按「无层级」处理）。
 * fromISO 无法识别时返回空串。
 */
export function suggestReviewDueAt(
  ap: ApLevel | '',
  layerOrFrom: FmeaLayer | string,
  fromISO?: string,
): string {
  const withLayer = fromISO !== undefined;
  const layer = withLayer ? String(layerOrFrom ?? '') : '';
  const from = isoDateOnly(withLayer ? fromISO : String(layerOrFrom ?? ''));
  if (!from) return '';
  return addMonths(from, reviewCycleMonths(ap, layer));
}

/** 日期差（天）：to - from，任一无法识别返回 null */
function dayDiff(fromISO: string, toISO: string): number | null {
  const a = isoDateOnly(fromISO);
  const b = isoDateOnly(toISO);
  if (!a || !b) return null;
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (Number.isNaN(ta) || Number.isNaN(tb)) return null;
  return Math.round((tb - ta) / 86400000);
}

/** 复审即将到期：复审日期晚于今天，但在 warnDays 天窗口内（作废 / 归档不计） */
export function isReviewSoon(
  record: Pick<FmeaRecord, 'reviewDueAt' | 'status'>,
  todayISO: string,
  warnDays = 30,
): boolean {
  if (record.status === 'voided' || record.status === 'archived') return false;
  const days = dayDiff(todayISO, record.reviewDueAt);
  if (days === null || days <= 0) return false;
  return days <= Math.max(1, Math.trunc(warnDays));
}

/** 复审提醒条目 */
export interface FmeaReviewAlertItem {
  id: string;
  title: string;
  reviewDueAt: string;
  /** 距复审日期的天数：≤0 表示已到期，>0 表示还有几天到期 */
  daysLeft: number;
  /** 已到期 / 逾期 */
  overdue: boolean;
  apLevel: ApLevel | '';
  owner: string;
  layer: FmeaLayer;
}

/** 复审提醒结果（到期 + 即将到期） */
export interface FmeaReviewAlerts {
  /** 判定基准日 YYYY-MM-DD */
  today: string;
  /** 提前提醒窗口（天） */
  warnDays: number;
  /** 已到期 / 逾期（按到期日升序） */
  due: FmeaReviewAlertItem[];
  /** 窗口内即将到期（按到期日升序） */
  soon: FmeaReviewAlertItem[];
  /** 合计（due + soon） */
  total: number;
}

/** 失效链分组（同一归组键的多条记录 = 一个 FMEA 条目的多条失效链） */
export interface FmeaChainGroup {
  groupId: string;
  /** 组内记录（按链号升序；链号缺失的排在后面，按编号排序） */
  members: FmeaRecord[];
}

/** 单条记录的失效链位置：链号 / 组内链数 / 同组其它编号 */
export interface FmeaChainPosition {
  groupId: string;
  /** 链号（表内「失效链号」优先，缺省按组内顺序补 1..n） */
  chainNo: number;
  /** 组内链数 */
  size: number;
  /** 同组其它条目编号 */
  otherIds: string[];
}

/**
 * 失效链归组：按 groupId 聚合可见记录，计算每条记录在组内的链号与链数。
 * 未填 groupId 的记录不归组（index 中不出现），界面上不显示「链 x/y」徽标。
 */
export function groupFmeaChains(records: FmeaRecord[]): {
  groups: FmeaChainGroup[];
  index: Record<string, FmeaChainPosition>;
} {
  const bucket = new Map<string, FmeaRecord[]>();
  for (const rec of records || []) {
    const key = String(rec?.groupId || '').trim();
    if (!key) continue;
    const list = bucket.get(key);
    if (list) list.push(rec);
    else bucket.set(key, [rec]);
  }
  const groups: FmeaChainGroup[] = [];
  const index: Record<string, FmeaChainPosition> = {};
  for (const [groupId, list] of bucket) {
    // 链号：表内有值时优先，否则按出现顺序；序号相同的按编号兜底，保证顺序稳定
    const numbered = list.map((rec, i) => {
      const raw = Number(String(rec.chainNo || '').trim());
      return { rec, seq: Number.isInteger(raw) && raw > 0 ? raw : i + 1 };
    });
    // 表内链号重复（同一组出现两个「1」）时按出现顺序重排，避免界面出现两条「链 1/2」
    if (new Set(numbered.map((x) => x.seq)).size !== numbered.length) {
      numbered.forEach((x, i) => {
        x.seq = i + 1;
      });
    }
    numbered.sort((a, b) => a.seq - b.seq || String(a.rec.id).localeCompare(String(b.rec.id)));
    const members = numbered.map((x) => x.rec);
    groups.push({ groupId, members });
    members.forEach((rec, i) => {
      index[String(rec.id)] = {
        groupId,
        chainNo: numbered[i].seq,
        size: members.length,
        otherIds: members.filter((m) => m !== rec).map((m) => String(m.id)),
      };
    });
  }
  return { groups, index };
}

/**
 * 复审到期提醒：按复审矩阵算出的「下次复审日期」与今天比较，
 * 输出已到期与 warnDays 天内即将到期的条目（作废 / 归档不计，与 isReviewDue 口径一致）。
 */
export function fmeaReviewAlerts(
  records: FmeaRecord[],
  todayISO = new Date().toISOString().slice(0, 10),
  warnDays = 30,
): FmeaReviewAlerts {
  const today = isoDateOnly(todayISO);
  const window = Math.max(1, Math.trunc(warnDays));
  const due: FmeaReviewAlertItem[] = [];
  const soon: FmeaReviewAlertItem[] = [];
  if (!today) return { today: '', warnDays: window, due, soon, total: 0 };
  for (const rec of records || []) {
    if (!rec) continue;
    if (rec.status === 'voided' || rec.status === 'archived') continue;
    const daysLeft = dayDiff(today, rec.reviewDueAt);
    if (daysLeft === null) continue;
    if (daysLeft > window) continue;
    const item: FmeaReviewAlertItem = {
      id: String(rec.id || ''),
      title: String(rec.title || rec.failureMode || ''),
      reviewDueAt: isoDateOnly(rec.reviewDueAt),
      daysLeft,
      overdue: daysLeft <= 0,
      apLevel: rec.apLevel || '',
      owner: String(rec.owner || ''),
      layer: rec.layer || '案例层',
    };
    if (item.overdue) due.push(item);
    else soon.push(item);
  }
  const byDays = (a: FmeaReviewAlertItem, b: FmeaReviewAlertItem) =>
    a.daysLeft - b.daysLeft || a.id.localeCompare(b.id);
  due.sort(byDays);
  soon.sort(byDays);
  return { today, warnDays: window, due, soon, total: due.length + soon.length };
}

export interface FmeaPublishCheck {
  errors: string[];
  warnings: string[];
}

/**
 * 发布前校验（review → published）：
 * 层级/条目类型/方法版本/密级/适用范围必填，S/O/D 必须 1–10 整数，
 * 措施内容、责任人、计划完成日期必填；审核/批准人缺失只给警告，不阻断。
 */
export function validateBeforePublish(record: FmeaDraft): FmeaPublishCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const req = (value: string, label: string) => {
    if (!String(value || '').trim()) errors.push(`${label}不能为空`);
  };
  req(record.layer, '层级');
  req(record.entryType, '条目类型');
  req(record.methodVersion, '方法版本');
  req(record.confidentiality, '密级');
  req(record.scope, '适用范围');

  const sod: Array<[string, string]> = [
    ['严重度 S', record.severity],
    ['发生度 O', record.occurrence],
    ['探测度 D', record.detection],
  ];
  for (const [label, value] of sod) {
    const text = String(value ?? '').trim();
    const n = Number(text);
    if (!text || !Number.isInteger(n) || n < 1 || n > 10) {
      errors.push(`${label} 必须是 1–10 的整数（当前：${text || '空'}）`);
    }
  }

  req(record.action, '措施内容');
  req(record.owner, '措施责任人');
  if (!isoDateOnly(record.actionPlanDate)) {
    errors.push('措施计划完成日期不能为空，且需为 YYYY-MM-DD 格式');
  }
  if (!String(record.reviewedBy || '').trim()) warnings.push('未填写审核人，建议补充后发布（不阻断发布）');
  if (!String(record.approvedBy || '').trim()) warnings.push('未填写批准人，建议补充后发布（不阻断发布）');
  // 条目名称 / 预防与探测控制 / 评分依据：缺失只提示，不阻断发布
  if (!String(record.title || '').trim()) warnings.push('未填写条目名称/标题，建议补充后发布（不阻断发布）');
  if (
    !String(record.preventionControl || '').trim() &&
    !String(record.detectionControl || '').trim()
  ) {
    warnings.push('预防控制与探测控制均为空，建议补充现行控制后发布（不阻断发布）');
  }
  const sodFilled = [record.severity, record.occurrence, record.detection].every((v) =>
    String(v ?? '').trim(),
  );
  if (!String(record.rationale || '').trim() && sodFilled) {
    warnings.push('已填写 S/O/D 但未填写评分依据，建议补充后发布（不阻断发布）');
  }
  // 版本号：空或 V0.x 由发布逻辑自动升到 V1.0（不阻断），只有格式非法才报错
  const version = String(record.version || '').trim();
  if (version && !isValidFmeaVersion(version)) {
    errors.push(`版本号格式不合法（${version}），应形如 V1.0`);
  }
  return { errors, warnings };
}

/**
 * 编号规则（《FMEA 库建立策略》4.5 编码规则）
 *
 * V3（当前，仅用于新建条目；旧编号一律不改名、不迁移）
 *       FM-{层码}-{类型码}-{族码}-{四位序号}
 *       例：FM-CAS-CASE-A-0001 = 案例层 / 案例 / 产品族 A / 第 1 条
 *       序号按「层 + 类型 + 族」分组递增，扫描库内全部文件名（含已作废条目），作废后序号不复用。
 *
 * V2（历史，只读兼容）：FM-{产品族代码}-{部件代码}-{三位序号}-v{两位版本}
 *       例：FM-A-A03-001-v01、FM-U-U-007-v03
 *
 * V1（历史 Excel 迁移）：FM-{年份}-{三位序号}
 *       例：FM-2026-015
 */

/** 层码（层 → 编码） */
export const FMEA_LAYER_CODES: Record<FmeaLayer, string> = {
  基础层: 'BAS',
  家族层: 'FAM',
  项目层: 'PRJ',
  案例层: 'CAS',
};

/** 层反查表（编码 → 层） */
export const FMEA_LAYER_BY_CODE: Record<string, FmeaLayer> = Object.fromEntries(
  Object.entries(FMEA_LAYER_CODES).map(([label, code]) => [code, label as FmeaLayer]),
);

/** 类型码（条目类型 → 编码） */
export const FMEA_TYPE_CODES: Record<FmeaEntryType, string> = {
  DFMEA: 'DFMEA',
  PFMEA: 'PFMEA',
  'FMEA-MSR': 'MSR',
  FMECA: 'FMECA',
  案例: 'CASE',
  模板: 'TPL',
  标准: 'STD',
};

/** 类型反查表（编码 → 条目类型） */
export const FMEA_TYPE_BY_CODE: Record<string, FmeaEntryType> = Object.fromEntries(
  Object.entries(FMEA_TYPE_CODES).map(([label, code]) => [code, label as FmeaEntryType]),
);

/** 从产品大类/小类文本取代码（如 "A 空气滤清器总成" → "A"；"A03 滤芯总成" → "A03"） */
export function productCodes(major: string, minor: string): { family: string; part: string } {
  const fam = String(major || '').match(/^([A-JU])/)?.[1] || 'U';
  // 先用小类里的编码；没有小类编码时，未分类桶用 U，其余用大类+XX 兜底
  const minorCode = String(minor || '').match(/^([A-J]\d{2})/)?.[1];
  const part = minorCode || (fam === 'U' ? 'U' : `${fam}XX`);
  return { family: fam, part };
}

/** V3 族码：取产品大类首字母 A~J，取不到用 GEN */
export function familyCodeOfDraft(draft: Pick<FmeaDraft, 'productCategory'>): string {
  const m = String(draft.productCategory || '').trim().match(/^([A-J])/i);
  return m ? m[1].toUpperCase() : 'GEN';
}

/** V3 编号：FM-{层码}-{类型码}-{族码}-{四位序号} */
export function formatFmeaIdV3(
  layer: FmeaLayer,
  entryType: FmeaEntryType,
  familyCode: string,
  seq: number,
): string {
  const l = FMEA_LAYER_CODES[layer] || 'CAS';
  const t = FMEA_TYPE_CODES[entryType] || 'CASE';
  const f = String(familyCode || '').toUpperCase() || 'GEN';
  return `FM-${l}-${t}-${f}-${String(seq).padStart(4, '0')}`;
}

/** 新版编号 */
export function formatFmeaIdV2(family: string, part: string, seq: number, version = 1): string {
  const f = (family || 'U').toUpperCase();
  const p = (part || 'U').toUpperCase();
  return `FM-${f}-${p}-${String(seq).padStart(3, '0')}-v${String(version).padStart(2, '0')}`;
}

/** 旧版编号（历史 Excel 迁移时使用，按当年连续编号） */
export function formatFmeaIdV1(year: number, seq: number): string {
  return `FM-${year}-${String(seq).padStart(3, '0')}`;
}

/** 编号解析：区分 V1 / V2 / V3 格式 */
export interface ParsedFmeaId {
  isV2: boolean;
  isV3?: boolean;
  layerCode?: string;
  typeCode?: string;
  family?: string;
  part?: string;
  seq?: number;
  version?: number;
  year?: number;
  legacy?: string; // 完整旧格式编号
}

export function parseFmeaId(id: string): ParsedFmeaId {
  const s = String(id || '').toUpperCase();
  const v3 = s.match(/^FM-(BAS|FAM|PRJ|CAS)-([A-Z]{2,5})-(GEN|[A-J])-(\d{4,})$/);
  if (v3) {
    return {
      isV2: false,
      isV3: true,
      layerCode: v3[1],
      typeCode: v3[2],
      family: v3[3],
      seq: Number(v3[4]),
    };
  }
  const v2 = s.match(/^FM-([A-JU])-([A-J]\d{2}|U|UXX|XX)-(\d{3,})-V(\d{2})$/);
  if (v2) {
    return { isV2: true, family: v2[1], part: v2[2], seq: Number(v2[3]), version: Number(v2[4]) };
  }
  const v1 = s.match(/^FM-(\d{4})-(\d{3,})$/);
  if (v1) {
    return { isV2: false, year: Number(v1[1]), seq: Number(v1[2]), legacy: s };
  }
  return { isV2: false, legacy: s };
}

/** 取编号里的产品族代码（V1 旧格式返回 U） */
export function familyOfId(id: string): string {
  const p = parseFmeaId(id);
  return p.isV2 || p.isV3 ? p.family || 'U' : 'U';
}

/** 取编号里的部件代码（V1 / V3 编号不含部件代码，返回 U） */
export function partOfId(id: string): string {
  const p = parseFmeaId(id);
  if (p.isV3) return 'U';
  return p.isV2 ? p.part || 'U' : 'U';
}

/** 取编号里的序号（三种格式都能取） */
export function seqOfId(id: string): number {
  const p = parseFmeaId(id);
  return p.seq ?? 0;
}

/** 取编号里的版本（旧格式 / V3 视为 v01，V3 版本号由独立字段承载） */
export function versionOfId(id: string): number {
  const p = parseFmeaId(id);
  return p.isV2 && p.version ? p.version : 1;
}

/**
 * 同一产品族+部件下取下一个可用序号（V2，历史兼容）
 * 旧格式条目算在 "U/U" 桶里
 */
export function nextFmeaIdV2(fileNames: string[], family: string, part: string, version = 1): string {
  const F = (family || 'U').toUpperCase();
  const P = (part || 'U').toUpperCase();
  let max = 0;
  for (const name of fileNames) {
    const p = parseFmeaId(String(name).replace(/\.parquet$/i, ''));
    if (p.isV2 && p.family === F && p.part === P) {
      max = Math.max(max, p.seq ?? 0);
    }
  }
  return formatFmeaIdV2(F, P, max + 1, version);
}

/**
 * 同一「层 + 类型 + 族」下取下一个可用序号（V3，新建条目用）
 * 传入库内全部文件名（含已作废条目所在文件），作废后序号不复用。
 */
export function nextFmeaIdV3(
  fileNames: string[],
  layer: FmeaLayer,
  entryType: FmeaEntryType,
  familyCode: string,
): string {
  const L = FMEA_LAYER_CODES[layer] || 'CAS';
  const T = FMEA_TYPE_CODES[entryType] || 'CASE';
  const F = String(familyCode || '').toUpperCase() || 'GEN';
  let max = 0;
  for (const name of fileNames) {
    const p = parseFmeaId(String(name).replace(/\.parquet$/i, ''));
    if (p.isV3 && p.layerCode === L && p.typeCode === T && p.family === F) {
      max = Math.max(max, p.seq ?? 0);
    }
  }
  return formatFmeaIdV3(layer, entryType, F, max + 1);
}

/** 向后兼容：旧版按年份顺序（Excel 迁移用） */
export function nextFmeaIdV1(fileNames: string[], year: number): string {
  let max = 0;
  for (const name of fileNames) {
    const p = parseFmeaId(String(name).replace(/\.parquet$/i, ''));
    if (!p.isV2 && p.year === year) max = Math.max(max, p.seq ?? 0);
  }
  return formatFmeaIdV1(year, max + 1);
}

/** 同一卡片升版：V2 序号不变、版本号 +1；V3 编号不含版本号，编号保持不变 */
export function bumpVersion(id: string): string {
  const p = parseFmeaId(id);
  if (!p.isV2) return id; // 旧格式 / V3 升版仍保原编号
  return formatFmeaIdV2(p.family!, p.part!, p.seq!, (p.version || 1) + 1);
}

/** 兼容别名（保留原名便于现有调用点逐步迁移） */
export const formatFmeaId = formatFmeaIdV2;
export const nextFmeaId = nextFmeaIdV2;

/** 归档文件名即编号 */
export function fmeaFileName(id: string): string {
  return `${cleanFileName(id)}.parquet`;
}

/** 从归档文件名取编号（V1 / V2 / V3 均可） */
export function parseFmeaFileName(name: string): string {
  const stem = String(name || '').replace(/\.(parquet|json|csv)$/i, '');
  // 优先 V3 / V2 结构化编号
  const parsed = parseFmeaId(stem);
  if (parsed.isV2 || parsed.isV3) return stem.toUpperCase();
  // V1 旧格式兜底
  const legacy = stem.match(/FM-\d{4}-\d{3,}/i);
  return legacy ? legacy[0].toUpperCase() : stem.toUpperCase();
}

/* ============ P1：独立版本号（语义版本 Vx.y，与修订号 revision 分离） ============ */

/** 草稿默认版本：V0.1 不占正式版本，发布时自动升到 V1.0 */
export const DEFAULT_FMEA_VERSION = 'V0.1';

/** 解析 Vx.y（大小写 V 均可，必须带小数点） */
export function parseFmeaVersion(version: string): { major: number; minor: number } | null {
  const m = String(version ?? '').trim().match(/^[Vv](\d+)\.(\d+)$/);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

export function formatFmeaVersion(major: number, minor: number): string {
  const ma = Number.isFinite(major) && major > 0 ? Math.trunc(major) : 0;
  const mi = Number.isFinite(minor) && minor > 0 ? Math.trunc(minor) : 0;
  return `V${ma}.${mi}`;
}

/** 合法性：必须形如 V数字.数字（允许 V0.1） */
export function isValidFmeaVersion(version: string): boolean {
  return parseFmeaVersion(version) !== null;
}

/** 规范化：能识别时输出 Vx.y（允许省略 V），识别不了返回空串 */
export function normalizeFmeaVersion(version: string): string {
  const parsed = parseFmeaVersion(version);
  if (parsed) return formatFmeaVersion(parsed.major, parsed.minor);
  const loose = String(version ?? '').trim().match(/^(\d+)\.(\d+)$/);
  return loose ? formatFmeaVersion(Number(loose[1]), Number(loose[2])) : '';
}

/** 升版：major 进位到 x.0；minor 次版本 +1（V1.0→V1.1、V0.1→V0.2） */
export function bumpFmeaVersion(version: string, kind: 'major' | 'minor' = 'minor'): string {
  const parsed = parseFmeaVersion(version) ?? { major: 0, minor: 1 };
  return kind === 'major'
    ? formatFmeaVersion(parsed.major + 1, 0)
    : formatFmeaVersion(parsed.major, parsed.minor + 1);
}

/** 发布用版本：空或 V0.x 自动升为 V1.0，V1.0 及以上保持不变 */
export function promoteFmeaVersion(version: string): string {
  const parsed = parseFmeaVersion(version);
  if (!parsed || parsed.major === 0) return 'V1.0';
  return formatFmeaVersion(parsed.major, parsed.minor);
}

/** 旧记录（无 version 字段）按修订号推导：revision=1 → V1.0、revision=3 → V1.2 */
export function deriveFmeaVersionFromRevision(revision: number): string {
  const n = Number(revision) > 0 ? Math.trunc(Number(revision)) : 1;
  return formatFmeaVersion(1, n - 1);
}

/** 反序列化记录（兼容 v1 旧文件：缺字段按默认值补齐，不做物理迁移） */
export function parseFmeaRecord(text: string): FmeaRecord | null {
  try {
    const raw = JSON.parse(text) as Partial<FmeaRecord>;
    if (!raw) return null;
    const schema: string = typeof raw.schema === 'string' ? raw.schema : '';
    if (schema !== FMEA_SCHEMA && schema !== FMEA_SCHEMA_V1) return null;
    const id = typeof raw.id === 'string' ? raw.id : '';
    if (!id) return null;
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const revision = Number(raw.revision) > 0 ? Number(raw.revision) : 1;
    return {
      schema: FMEA_SCHEMA,
      id,
      system: str(raw.system),
      machine: str(raw.machine),
      part: str(raw.part),
      title: str(raw.title),
      productCategory: str(raw.productCategory),
      productSubCategory: str(raw.productSubCategory),
      material: str(raw.material),
      failureMode: str(raw.failureMode),
      failureCode: str(raw.failureCode),
      failureModeImage: str(raw.failureModeImage),
      failureEffect: str(raw.failureEffect),
      failureCause: str(raw.failureCause),
      preventionControl: str(raw.preventionControl),
      detectionControl: str(raw.detectionControl),
      failureCategory: str(raw.failureCategory),
      causeCategory: str(raw.causeCategory),
      causeCode: str(raw.causeCode),
      apLevel: str(raw.apLevel) as ApLevel | '',
      rpn: typeof raw.rpn === 'number' ? raw.rpn : null,
      failureModeMaster: (str(raw.failureModeMaster) || '') as FailureModeMaster | '',
      failureCauseMaster: (str(raw.failureCauseMaster) || '') as FailureCauseMaster | '',
      failureEffectMaster: (str(raw.failureEffectMaster) || '') as FailureEffectMaster | '',
      riskLevel: normalizeRiskLevel(raw.riskLevel),
      severity: str(raw.severity),
      occurrence: str(raw.occurrence),
      detection: str(raw.detection),
      rationale: str(raw.rationale),
      severityBefore: str(raw.severityBefore),
      occurrenceBefore: str(raw.occurrenceBefore),
      detectionBefore: str(raw.detectionBefore),
      action: str(raw.action),
      measureActual: str(raw.measureActual),
      measureType: str(raw.measureType),
      verificationStatus: str(raw.verificationStatus),
      designGuide: str(raw.designGuide),
      conclusion: str(raw.conclusion),
      keywords: str(raw.keywords),
      actionImage: str(raw.actionImage),
      remark: str(raw.remark),
      owner: str(raw.owner),
      recordDate: str(raw.recordDate),
      layer: normalizeLayer(raw.layer),
      entryType: normalizeEntryType(raw.entryType),
      methodVersion: normalizeMethodVersion(raw.methodVersion),
      confidentiality: normalizeConfidentiality(raw.confidentiality),
      scope: str(raw.scope),
      family: str(raw.family),
      linkedProject: str(raw.linkedProject),
      stage: str(raw.stage),
      // 旧记录没有 version：按修订号推导（只读推导，不写盘）
      version: normalizeFmeaVersion(str(raw.version)) || deriveFmeaVersionFromRevision(revision),
      supersededBy: str(raw.supersededBy),
      legacyCode: str(raw.legacyCode),
      sourceCode: str(raw.sourceCode),
      chainNo: str(raw.chainNo),
      groupId: str(raw.groupId),
      preparedBy: str(raw.preparedBy),
      reviewedBy: str(raw.reviewedBy),
      approvedBy: str(raw.approvedBy),
      approvedAt: str(raw.approvedAt),
      reviewDueAt: str(raw.reviewDueAt),
      reviewCycleDays: str(raw.reviewCycleDays),
      lastReviewAt: str(raw.lastReviewAt),
      sourceRef: str(raw.sourceRef),
      attachment: str(raw.attachment),
      actionNo: str(raw.actionNo),
      actionCategory: normalizeActionCategory(raw.actionCategory),
      actionPlanDate: str(raw.actionPlanDate),
      actionDoneDate: str(raw.actionDoneDate),
      actionCloseDate: str(raw.actionCloseDate),
      actionStatus: normalizeActionStatus(raw.actionStatus),
      actionVerifyMethod: str(raw.actionVerifyMethod),
      actionVerifyResult: str(raw.actionVerifyResult),
      status: FMEA_STATUS_ORDER.includes(raw.status as FmeaStatus)
        ? (raw.status as FmeaStatus)
        : 'published', // 旧文件没 status 字段 → 默认已发布
      statusHistory: Array.isArray(raw.statusHistory)
        ? (raw.statusHistory as FmeaStatusChange[]).filter(
            (e) => e && typeof e.from === 'string' && typeof e.to === 'string' && typeof e.at === 'string',
          )
        : [],
      sourceSheet: str(raw.sourceSheet),
      citations: parseFmeaCitations((raw as { citations?: unknown }).citations),
      changes: parseFmeaChanges((raw as { changes?: unknown }).changes),
      auditLog: parseFmeaAudit((raw as { auditLog?: unknown }).auditLog),
      signoffs: parseFmeaSignoffs((raw as { signoffs?: unknown }).signoffs),
      attachments: parseFmeaAttachments((raw as { attachments?: unknown }).attachments),
      reuseLinks: parseFmeaReuse((raw as { reuseLinks?: unknown }).reuseLinks),
      createdAt: str(raw.createdAt),
      updatedAt: str(raw.updatedAt),
      createdBy: str(raw.createdBy),
      createdByDisplay: str(raw.createdByDisplay),
      updatedBy: str(raw.updatedBy),
      revision,
      useCount: Number(raw.useCount) > 0 ? Number(raw.useCount) : 0,
    };
  } catch {
    return null;
  }
}

/** 序列化（浏览器调试 / 测试用；正式入库写 Parquet） */
export function serializeFmeaRecord(rec: FmeaRecord): string {
  return JSON.stringify(rec, null, 2);
}

/** 记录 → 草稿（编辑回填） */
export function draftFromRecord(rec: FmeaRecord): FmeaDraft {
  return {
    system: rec.system,
    machine: rec.machine,
    part: rec.part,
    title: rec.title,
    productCategory: rec.productCategory,
    productSubCategory: rec.productSubCategory,
    material: rec.material,
    failureMode: rec.failureMode,
    failureCode: rec.failureCode,
    failureModeImage: rec.failureModeImage,
    failureEffect: rec.failureEffect,
    failureCause: rec.failureCause,
    preventionControl: rec.preventionControl,
    detectionControl: rec.detectionControl,
    failureCategory: rec.failureCategory,
    causeCategory: rec.causeCategory,
    causeCode: rec.causeCode,
    apLevel: rec.apLevel,
    rpn: rec.rpn,
    failureModeMaster: rec.failureModeMaster,
    failureCauseMaster: rec.failureCauseMaster,
    failureEffectMaster: rec.failureEffectMaster,
    riskLevel: rec.riskLevel,
    severity: rec.severity,
    occurrence: rec.occurrence,
    detection: rec.detection,
    rationale: rec.rationale,
    severityBefore: rec.severityBefore,
    occurrenceBefore: rec.occurrenceBefore,
    detectionBefore: rec.detectionBefore,
    action: rec.action,
    measureActual: rec.measureActual,
    measureType: rec.measureType,
    verificationStatus: rec.verificationStatus,
    designGuide: rec.designGuide,
    conclusion: rec.conclusion,
    keywords: rec.keywords,
    actionImage: rec.actionImage,
    remark: rec.remark,
    owner: rec.owner,
    recordDate: rec.recordDate,
    layer: rec.layer,
    entryType: rec.entryType,
    methodVersion: rec.methodVersion,
    confidentiality: rec.confidentiality,
    scope: rec.scope,
    family: rec.family,
    linkedProject: rec.linkedProject,
    stage: rec.stage,
    version: rec.version || deriveFmeaVersionFromRevision(rec.revision),
    supersededBy: rec.supersededBy || '',
    legacyCode: rec.legacyCode,
    sourceCode: rec.sourceCode,
    chainNo: rec.chainNo,
    groupId: rec.groupId,
    preparedBy: rec.preparedBy,
    reviewedBy: rec.reviewedBy,
    approvedBy: rec.approvedBy,
    approvedAt: rec.approvedAt,
    reviewDueAt: rec.reviewDueAt,
    reviewCycleDays: rec.reviewCycleDays,
    lastReviewAt: rec.lastReviewAt,
    sourceRef: rec.sourceRef,
    attachment: rec.attachment,
    actionNo: rec.actionNo,
    actionCategory: rec.actionCategory,
    actionPlanDate: rec.actionPlanDate,
    actionDoneDate: rec.actionDoneDate,
    actionCloseDate: rec.actionCloseDate,
    actionStatus: rec.actionStatus,
    actionVerifyMethod: rec.actionVerifyMethod,
    actionVerifyResult: rec.actionVerifyResult,
    status: rec.status,
    statusHistory: rec.statusHistory,
  };
}

/** 草稿 → 记录（新建或升版） */
export function buildFmeaRecord(
  draft: FmeaDraft,
  meta: {
    id: string;
    sourceSheet?: string;
    username: string;
    displayName?: string;
    previous?: FmeaRecord | null;
  },
): FmeaRecord {
  const now = new Date().toISOString();
  // 入库前统一补齐分类 / 风险等级 / 结论 / 设计规避，检索与详情无需再兜底
  const structured = applyStructuredDefaults(draft);
  // 状态：如果有 previous，保持 previous 的状态与历史；没有则用 draft.status + 初始化历史
  const status: FmeaStatus = meta.previous?.status ?? draft.status ?? 'draft';
  const baseHistory = meta.previous?.statusHistory ?? draft.statusHistory ?? [];
  // 第一次入库时，如果不是 draft，需要有一条初始历史
  const statusHistory: FmeaStatusChange[] =
    baseHistory.length > 0 || status === 'draft'
      ? baseHistory
      : [
          {
            from: 'draft',
            to: status,
            at: now,
            by: meta.displayName || meta.username,
            note: '首次入库时继承状态',
          },
        ];
  return {
    schema: FMEA_SCHEMA,
    id: meta.id,
    ...structured,
    // 版本号统一存 Vx.y；草稿留空时用默认 V0.1（升版时由调用方 +0.1）
    version:
      normalizeFmeaVersion(structured.version) ||
      meta.previous?.version ||
      DEFAULT_FMEA_VERSION,
    status,
    statusHistory,
    sourceSheet: meta.sourceSheet ?? meta.previous?.sourceSheet ?? '',
    citations: meta.previous?.citations ?? [],
    changes: meta.previous?.changes ?? [],
    auditLog: meta.previous?.auditLog ?? [],
    signoffs: meta.previous?.signoffs ?? [],
    attachments: meta.previous?.attachments ?? [],
    reuseLinks: meta.previous?.reuseLinks ?? [],
    createdAt: meta.previous?.createdAt || now,
    updatedAt: now,
    createdBy: meta.previous?.createdBy || meta.username,
    createdByDisplay: meta.previous?.createdByDisplay || meta.displayName || meta.username,
    updatedBy: meta.username,
    revision: meta.previous ? meta.previous.revision + 1 : 1,
    useCount: meta.previous?.useCount ?? 0,
  };
}

const CSV_HEADER = [
  '编号',
  '系统/子系统',
  '机种名称',
  '部件名称',
  '产品大类',
  '产品小类',
  '本体使用材料',
  '潜在的失效模式',
  '失效模式编码',
  '失效分类',
  '潜在的失效后果',
  '潜在的失效起因/机理',
  '原因编码',
  '原因分类',
  '严重度S（前）',
  '频度O（前）',
  '探测度D（前）',
  '措施后S',
  '措施后O',
  '措施后D',
  '风险等级',
  '建议的措施',
  '实际采取的措施',
  '措施类型',
  '验证状态',
  '设计规避',
  '一句话结论',
  '关键词',
  '备注',
  '责任人',
  '记录时间',
  '引用次数',
  // P0 新增列：追加在原有列序之后，避免破坏既有导出
  '层级',
  '条目类型',
  '方法版本',
  '密级',
  '适用范围',
  '产品/工艺族',
  '关联项目/型号/产线',
  '阶段',
  '编制',
  '审核',
  '批准',
  '批准日期',
  '下次复审日期',
  '来源',
  '附件',
  '措施编号',
  '措施类别（预防/探测）',
  '计划完成日期',
  '实际完成日期',
  '关闭日期',
  '措施状态',
  '验证方法',
  '验证结果',
  // P1 新增列：追加在原有列序之后，避免破坏既有导出
  '版本号',
  '替代条目',
  // P1 变更单：追加在末尾，旧数据无变更单时计 0
  '变更次数',
  '待批变更数',
  // P1 审计日志：追加在末尾，旧数据无审计记录时计 0
  '审计条数',
  // P2 复用关系：来源数与被复用次数（被复用次数由调用方传入统计表）
  '复用来源数',
  '被复用次数',
  // P2 导入映射补齐列：追加在末尾，旧数据为空串
  '条目名称/标题',
  '历史编码',
  '预防控制',
  '探测控制',
  '评分依据',
  '复审周期（天）',
  '上次复审日期',
  // P2 源编码：追加在末尾，旧数据为空串
  '源编码',
  // 失效链归组：追加在末尾，旧数据为空串
  '失效链号',
  '失效链归组键',
  // 证据附件：追加在末尾，旧数据为空串
  '附件清单',
];

function csvCell(v: string | number): string {
  return `"${String(v ?? '').replace(/"/g, '""')}"`;
}

/** 单张卡片导出为 CSV（Excel 可直接打开）；reusedCount = 该条目被库内其他条目复用的次数 */
export function fmeaRecordToCsv(rec: FmeaRecord, reusedCount = 0): string {
  return [
    '\uFEFF' + CSV_HEADER.join(','),
    [
      rec.id,
      rec.system,
      rec.machine,
      rec.part,
      rec.productCategory,
      rec.productSubCategory,
      rec.material,
      rec.failureMode,
      rec.failureCode,
      rec.failureCategory,
      rec.failureEffect,
      rec.failureCause,
      rec.causeCode,
      rec.causeCategory,
      rec.severity,
      rec.occurrence,
      rec.detection,
      rec.severityBefore,
      rec.occurrenceBefore,
      rec.detectionBefore,
      rec.riskLevel,
      rec.action,
      rec.measureActual,
      rec.measureType,
      rec.verificationStatus,
      rec.designGuide,
      rec.conclusion,
      rec.keywords,
      rec.remark,
      rec.owner,
      rec.recordDate,
      rec.citations.length,
      rec.layer,
      rec.entryType,
      rec.methodVersion,
      rec.confidentiality,
      rec.scope,
      rec.family,
      rec.linkedProject,
      rec.stage,
      rec.preparedBy,
      rec.reviewedBy,
      rec.approvedBy,
      rec.approvedAt,
      rec.reviewDueAt,
      rec.sourceRef,
      rec.attachment,
      rec.actionNo,
      rec.actionCategory,
      rec.actionPlanDate,
      rec.actionDoneDate,
      rec.actionCloseDate,
      rec.actionStatus,
      rec.actionVerifyMethod,
      rec.actionVerifyResult,
      rec.version,
      rec.supersededBy,
      // 变更单：旧记录没有 changes 字段，按 0 计
      (rec.changes || []).length,
      pendingChangeCount(rec.changes),
      // 审计日志：旧记录没有 auditLog 字段，按 0 计
      (rec.auditLog || []).length,
      // 复用关系：来源数取自本条 reuseLinks；被复用次数由调用方统计
      (rec.reuseLinks || []).length,
      Number(reusedCount) > 0 ? Math.trunc(Number(reusedCount)) : 0,
      rec.title,
      rec.legacyCode,
      rec.preventionControl,
      rec.detectionControl,
      rec.rationale,
      rec.reviewCycleDays,
      rec.lastReviewAt,
      rec.sourceCode,
      rec.chainNo,
      rec.groupId,
      (rec.attachments || []).map((a) => a.name).join('；'),
    ]
      .map(csvCell)
      .join(','),
  ].join('\r\n');
}

/** 项目 FMEA 工作表：按系统→产品族→部件分组，每组带 AP 汇总 */
export interface WorksheetItem {
  rec: FmeaRecord;
}

export interface WorksheetPartGroup {
  partKey: string;      // 部件名
  part: string;
  rows: WorksheetItem[]; // 该部件下的所有条目
  h: number;
  m: number;
  l: number;
  unknown: number;       // 缺 AP 评分
}

export interface WorksheetFamilyGroup {
  majorKey: string;       // "A 空气滤清器总成"
  majorLabel: string;     // "空气滤清器总成"（去掉大类编码）
  parts: WorksheetPartGroup[];
  h: number;
  m: number;
  l: number;
  unknown: number;
  totalRows: number;
}

export interface WorksheetSystemGroup {
  systemKey: string;
  systemLabel: string;
  families: WorksheetFamilyGroup[];
  h: number;
  m: number;
  l: number;
  unknown: number;
  totalRows: number;
}

export interface WorksheetSummary {
  totalRecords: number;
  published: number;
  draft: number;
  review: number;
  archived: number;
  h: number;
  m: number;
  l: number;
  unknown: number;
  families: Array<{ major: string; h: number; m: number; l: number; total: number }>;
}

export interface FmeaWorksheet {
  systems: WorksheetSystemGroup[];
  summary: WorksheetSummary;
}

/**
 * 把 FMEA 记录列表聚合成"项目 FMEA 工作表"结构。
 * 分组键：系统 → 产品大类 → 部件名；每一层都算 AP 分布（H/M/L/未知）。
 */
export function buildWorksheet(records: FmeaRecord[]): FmeaWorksheet {
  // 状态统计
  const summary: WorksheetSummary = {
    totalRecords: records.length,
    published: 0,
    draft: 0,
    review: 0,
    archived: 0,
    h: 0, m: 0, l: 0, unknown: 0,
    families: [],
  };

  // families 统计辅助
  const famStats = new Map<string, { major: string; h: number; m: number; l: number; total: number }>();

  // 第一层：按系统
  const sysMap = new Map<string, WorksheetSystemGroup>();
  for (const r of records) {
    // 状态计数
    if (r.status === 'published') summary.published++;
    else if (r.status === 'draft') summary.draft++;
    else if (r.status === 'review') summary.review++;
    else if (r.status === 'archived') summary.archived++;

    // AP 计数（summary 全局 + 家庭分类）
    const ap = r.apLevel;
    const bump = (which: 'h' | 'm' | 'l' | 'unknown', famMajor?: string) => {
      if (which === 'h') summary.h++;
      else if (which === 'm') summary.m++;
      else if (which === 'l') summary.l++;
      else summary.unknown++;
      if (famMajor) {
        const s = famStats.get(famMajor) || { major: famMajor, h: 0, m: 0, l: 0, total: 0 };
        if (which === 'h') s.h++;
        else if (which === 'm') s.m++;
        else if (which === 'l') s.l++;
        s.total++;
        famStats.set(famMajor, s);
      }
    };
    if (!ap) bump('unknown', r.productCategory);
    else if (ap === 'H') bump('h', r.productCategory);
    else if (ap === 'M') bump('m', r.productCategory);
    else if (ap === 'L') bump('l', r.productCategory);
    else bump('unknown', r.productCategory);

    // 构建分组键
    const sys = (r.system || '未分组系统').trim() || '未分组系统';
    const major = (r.productCategory || 'U 未分类').trim() || 'U 未分类';
    const part = (r.part || '未分类部件').trim() || '未分类部件';

    // 确保系统存在
    let sg = sysMap.get(sys);
    if (!sg) {
      sg = {
        systemKey: sys,
        systemLabel: sys === '未分组系统' ? '（未指定系统）' : sys,
        families: [],
        h: 0, m: 0, l: 0, unknown: 0,
        totalRows: 0,
      };
      sysMap.set(sys, sg);
    }
    sg.totalRows++;

    // 在系统下找/建 family
    let fg = sg.families.find((f) => f.majorKey === major);
    if (!fg) {
      fg = {
        majorKey: major,
        majorLabel: major.replace(/^[A-JU]\s+/, '').trim() || major,
        parts: [],
        h: 0, m: 0, l: 0, unknown: 0,
        totalRows: 0,
      };
      sg.families.push(fg);
    }
    fg.totalRows++;

    // family 的 AP 分布也同步
    const fAp = ap || '';
    if (!fAp) fg.unknown++;
    else if (fAp === 'H') fg.h++;
    else if (fAp === 'M') fg.m++;
    else if (fAp === 'L') fg.l++;
    else fg.unknown++;
    sg.h += (fAp === 'H' ? 1 : 0);
    sg.m += (fAp === 'M' ? 1 : 0);
    sg.l += (fAp === 'L' ? 1 : 0);
    sg.unknown += (!fAp || !['H', 'M', 'L'].includes(fAp) ? 1 : 0);

    // 在 family 下找/建 part
    let pg = fg.parts.find((p) => p.partKey === part);
    if (!pg) {
      pg = {
        partKey: part,
        part,
        rows: [],
        h: 0, m: 0, l: 0, unknown: 0,
      };
      fg.parts.push(pg);
    }
    pg.rows.push({ rec: r });
    if (!fAp) pg.unknown++;
    else if (fAp === 'H') pg.h++;
    else if (fAp === 'M') pg.m++;
    else if (fAp === 'L') pg.l++;
    else pg.unknown++;
  }

  // 排序：系统按 totalRows 降序；family 按 majorKey；part 按 totalRows 降序；rows 按 AP 紧急度
  for (const sg of sysMap.values()) {
    sg.families.sort((a, b) => a.majorKey.localeCompare(b.majorKey));
    for (const fg of sg.families) {
      fg.parts.sort((a, b) => b.rows.length - a.rows.length);
      for (const pg of fg.parts) {
        pg.rows.sort((a, b) => {
          const rank = (s: string) => (s === 'H' ? 0 : s === 'M' ? 1 : s === 'L' ? 2 : 3);
          return rank(a.rec.apLevel || '') - rank(b.rec.apLevel || '');
        });
      }
    }
  }
  const systems = Array.from(sysMap.values()).sort((a, b) => b.totalRows - a.totalRows);

  summary.families = Array.from(famStats.values()).sort((a, b) => b.total - a.total);

  return { systems, summary };
}

/** 七步法风格 CSV 导出（中文 + 英文双表头）；reusedCounts = 编号 → 被复用次数（缺省计 0） */
export function worksheetToCsv(
  ws: FmeaWorksheet,
  reusedCounts: Record<string, number> = {},
): string {
  const CN = [
    '系统', '产品族', '部件', '编号', '状态', '失效模式', '失效原因', '失效后果', 'S', 'O', 'D', 'AP', '风险',
    '建议措施', '实际措施', '责任人',
    // P0 新增列（追加在原有列之后）
    '层级', '条目类型', '方法版本', '密级', '适用范围', '产品/工艺族', '关联项目/型号/产线', '阶段',
    '编制', '审核', '批准', '批准日期', '下次复审日期', '来源', '附件',
    '措施编号', '措施类别（预防/探测）', '计划完成日期', '实际完成日期', '关闭日期', '措施状态', '验证方法', '验证结果',
    // P1 新增列（追加在原有列之后）
    '版本号', '替代条目',
    // P1 变更单（追加在末尾）
    '变更次数', '待批变更数',
    // P1 审计日志（追加在末尾）
    '审计条数',
    // P2 复用关系（追加在末尾）
    '复用来源数', '被复用次数',
    // P2 导入映射补齐列（追加在末尾）
    '条目名称/标题', '历史编码', '预防控制', '探测控制', '评分依据', '复审周期（天）', '上次复审日期',
    // P2 源编码（追加在末尾）
    '源编码',
  ];
  const EN = [
    'system', 'family', 'part', 'id', 'status', 'failureMode', 'failureCause', 'failureEffect', 'S', 'O', 'D', 'AP', 'risk',
    'action', 'measureActual', 'owner',
    'layer', 'entryType', 'methodVersion', 'confidentiality', 'scope', 'productFamily', 'linkedProject', 'stage',
    'preparedBy', 'reviewedBy', 'approvedBy', 'approvedAt', 'reviewDueAt', 'sourceRef', 'attachment',
    'actionNo', 'actionCategory', 'actionPlanDate', 'actionDoneDate', 'actionCloseDate', 'actionStatus',
    'actionVerifyMethod', 'actionVerifyResult',
    'version', 'supersededBy',
    'changeCount', 'pendingChangeCount',
    'auditCount',
    'reuseSourceCount', 'reusedCount',
    'title', 'legacyCode', 'preventionControl', 'detectionControl', 'rationale', 'reviewCycleDays', 'lastReviewAt',
    'sourceCode',
  ];
  const rows: string[][] = [CN, EN];
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  for (const sg of ws.systems) {
    for (const fg of sg.families) {
      for (const pg of fg.parts) {
        for (const item of pg.rows) {
          const r = item.rec;
          rows.push([
            esc(sg.systemLabel),
            esc(fg.majorLabel),
            esc(pg.part),
            esc(r.id),
            esc(r.status),
            esc(r.failureMode),
            esc(r.failureCause),
            esc(r.failureEffect),
            esc(r.severity),
            esc(r.occurrence),
            esc(r.detection),
            esc(r.apLevel),
            esc(r.riskLevel),
            esc(r.action),
            esc(r.measureActual),
            esc(r.owner),
            esc(r.layer),
            esc(r.entryType),
            esc(r.methodVersion),
            esc(r.confidentiality),
            esc(r.scope),
            esc(r.family),
            esc(r.linkedProject),
            esc(r.stage),
            esc(r.preparedBy),
            esc(r.reviewedBy),
            esc(r.approvedBy),
            esc(r.approvedAt),
            esc(r.reviewDueAt),
            esc(r.sourceRef),
            esc(r.attachment),
            esc(r.actionNo),
            esc(r.actionCategory),
            esc(r.actionPlanDate),
            esc(r.actionDoneDate),
            esc(r.actionCloseDate),
            esc(r.actionStatus),
            esc(r.actionVerifyMethod),
            esc(r.actionVerifyResult),
            esc(r.version),
            esc(r.supersededBy),
            esc((r.changes || []).length),
            esc(pendingChangeCount(r.changes)),
            esc((r.auditLog || []).length),
            esc((r.reuseLinks || []).length),
            esc(reusedCounts[r.id] || 0),
            esc(r.title),
            esc(r.legacyCode),
            esc(r.preventionControl),
            esc(r.detectionControl),
            esc(r.rationale),
            esc(r.reviewCycleDays),
            esc(r.lastReviewAt),
            esc(r.sourceCode),
          ]);
        }
      }
    }
  }
  return rows.map((r) => r.join(',')).join('\r\n');
}

export function fmeaCsvFileName(rec: FmeaRecord): string {
  return `${rec.id}.csv`;
}

/** 复制到剪贴板的卡片文本 */
export function fmeaCardText(rec: FmeaRecord): string {
  const line = (label: string, value: string) => (value ? `${label}：${value}\n` : '');
  return (
    `【FMEA 知识卡片】${rec.id}\n` +
    line('系统/子系统', rec.system) +
    line('机种名称', rec.machine) +
    line('部件名称', rec.part) +
    line('产品分类', [rec.productCategory, rec.productSubCategory].filter(Boolean).join(' / ')) +
    line('本体材料', rec.material) +
    line('失效模式', rec.failureMode) +
    line('失效模式编码', rec.failureCode) +
    line('失效分类', rec.failureCategory) +
    line('失效后果', rec.failureEffect) +
    line('失效起因/机理', rec.failureCause) +
    line('原因编码', rec.causeCode) +
    line('原因分类', rec.causeCategory) +
    line('风险等级', rec.riskLevel) +
    line('严重度/频度/探测度（前）', [rec.severity, rec.occurrence, rec.detection].filter(Boolean).join(' / ')) +
    line('建议措施', rec.action) +
    line('措施类型', rec.measureType) +
    line('验证状态', rec.verificationStatus) +
    line('设计规避', rec.designGuide) +
    line('一句话结论', rec.conclusion) +
    line('备注', rec.remark) +
    line('责任人', rec.owner) +
    line('记录时间', rec.recordDate)
  ).trim();
}

/** 检索用全文（小写、去多余空白） */
export function fmeaSearchText(rec: FmeaRecord): string {
  return [
    rec.id,
    rec.system,
    rec.machine,
    rec.part,
    rec.productCategory,
    rec.productSubCategory,
    rec.material,
    rec.failureMode,
    rec.failureCode,
    rec.failureCategory,
    rec.failureEffect,
    rec.failureCause,
    rec.causeCode,
    rec.causeCategory,
    rec.riskLevel,
    rec.action,
    rec.measureType,
    rec.verificationStatus,
    rec.designGuide,
    rec.conclusion,
    rec.keywords,
    rec.remark,
    rec.owner,
    rec.recordDate,
  ]
    .join(' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** CSV 模板：表头 + 一行明确标注「请删除本行」的示例，避免误入库 */
export function fmeaTemplateCsv(): string {
  const header = [
    '产品大类',
    '产品小类',
    '本体使用材料',
    '潜在的失效模式',
    '失效模式编码',
    '失效分类',
    '潜在的失效后果',
    '潜在的失效起因/机理',
    '原因编码',
    '原因分类',
    '严重度S（前）',
    '频度O（前）',
    '探测度D（前）',
    '风险等级',
    '建议的措施',
    '措施类型',
    '验证状态',
    '设计规避',
    '一句话结论',
    '关键词',
    '备注',
    '责任人',
    '记录时间',
  ];
  const example = [
    'A 空气滤清器总成',
    'A01 上壳体',
    'PP-T20',
    '壳体卡扣根部断裂',
    'F01 开裂/断裂',
    '开裂',
    '装配后松脱、密封失效',
    '卡扣根部壁厚不足且位于熔接痕处',
    'D03 卡扣/锁止设计不当',
    '设计',
    '',
    '',
    '',
    '高',
    '根部壁厚 1.5→2.0 mm，浇口移至非受力侧',
    '设计',
    '已验证有效',
    '卡扣根部圆角 ≥0.5 mm，避免熔接痕落在受力根部',
    '卡扣根部壁厚不足导致断裂',
    '空滤器, 卡扣, 熔接痕',
    '示例行，导入前请删除本行',
    '张三',
    '2026-01-15',
  ];
  const quote = (v: string) => `"${v.replace(/"/g, '""')}"`;
  return [header.map(quote).join(','), example.map(quote).join(',')].join('\r\n');
}
