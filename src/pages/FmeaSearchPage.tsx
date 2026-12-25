import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, type CtrUser, type FmeaHistoryEntry, type FmeaRecycleEntry } from '../api';
import { clearUnsaved, markUnsaved, registerSaveHandler } from '../unsaved';
import { IS_STANDARD } from '../edition';
import { FmeaImageCell, FmeaImageInput } from '../components/FmeaImageInput';
import { usePaneResize } from '../components/usePaneResize';
import { FmeaKpiPanel } from './FmeaKpiPanel';
import { computeAp } from '../report/fmeaRatings';
import {
  addFmeaCitation,
  allowedNextStatuses,
  AP_META,
  apDelta,
  applyMasterVocabulary,
  buildWorksheet,
  bumpFmeaVersion,
  classCode,
  deriveDesignGuide,
  deriveFmeaVersionFromRevision,
  deriveRiskLevel,
  draftFromRecord,
  expandFmeaTerms,
  familyCodeOfDraft,
  fmeaFileName,
  FMEA_ENTRY_TYPES,
  FMEA_STATUS_META,
  FMEA_STATUS_ORDER,
  fmeaCardText,
  fmeaCsvFileName,
  fmeaRecordToCsv,
  fmeaReviewAlerts,
  fmeaRpn,
  FMEA_FIELDS,
  FMEA_IMAGE_FIELDS,
  groupFmeaChains,
  hasAfterRatings,
  hasBeforeRatings,
  isActionOverdue,
  isReviewDue,
  isReviewSoon,
  nextFmeaIdV3,
  normalizeFmeaVersion,
  parseFmeaRecord,
  productMajorOf,
  productMinorOf,
  promoteFmeaVersion,
  scoreFmeaRecord,
  similarFmeaRecords,
  statusMeta,
  suggestReviewDueAt,
  tryTransitStatus,
  validateBeforePublish,
  validateFmeaDraft,
  worksheetToCsv,
  yearFromDate,
  type ApLevel,
  type FmeaConfidentiality,
  type FmeaDraft,
  type FmeaAttachment,
  type FmeaEntryType,
  type FmeaLayer,
  type FmeaRecord,
  type FmeaStatus,
  type RiskLevel,
} from '../report/fmea';
import {
  canChangeStatus,
  canCreate,
  canEdit,
  canExport,
  canSetConfidentiality,
  canSignoff,
  canDelete,
  canPurge,
  canView,
  canViewIgnoringScope,
  fmeaScopeSummary,
  isRecordInScope,
  resolveClearance,
  resolveFmeaRole,
  FMEA_CLEARANCES,
  FMEA_ROLE_META,
  type FmeaActor,
} from '../report/fmeaPermissions';
import {
  isSignoffComplete,
  newFmeaSignoff,
  signoffState,
  type FmeaSignoffLevel,
} from '../report/fmeaSignoff';
import {
  buildChangeNotice,
  countUnreadNotices,
  type FmeaNoticeItem,
} from '../report/fmeaNotice';
import {
  EXPORT_PURPOSES,
  buildExportLog,
  countPendingExportLogs,
  exportNeedsApproval,
  maxConfidentialityOf,
  withExportWatermark,
  type ExportWatermarkMeta,
  type FmeaExportLog,
} from '../report/fmeaExport';
import { BRAND } from '../branding';
import {
  collectFmeaTodos,
  fmeaTodoSummary,
  fmeaTodoText,
  type FmeaTodo,
} from '../report/fmeaTodo';
import {
  approveChange,
  canDecideChange,
  canRejectChange,
  canRequestChange,
  canSubmitChange,
  createChange,
  diffFmeaDraft,
  effectChange,
  hasPendingChange,
  pendingChangeCount,
  rejectChange,
  requiresChangeOrder,
  submitChange,
  FMEA_CHANGE_STATUS_META,
  FMEA_CHANGE_TYPE_META,
  FMEA_CHANGE_TYPES,
  type FmeaChange,
  type FmeaChangeFieldDiff,
  type FmeaChangeType,
} from '../report/fmeaChanges';
import {
  appendAudit,
  auditActionMeta,
  auditEntryFromStatus,
  diffAuditEntries,
  filterAudit,
  formatAuditTime,
  newAuditEntry,
  parseFmeaAudit,
  FMEA_AUDIT_ACTIONS,
  FMEA_AUDIT_ACTION_META,
  type FmeaAuditEntry,
} from '../report/fmeaAudit';
import {
  buildReusedDraft,
  canCreateFromTemplate,
  canReuseSource,
  countReusedMap,
  isReuseSource,
  isTemplateSource,
  reusedByOf,
  FMEA_REUSE_RELATION_META,
  FMEA_REUSE_RELATION_TYPES,
  FMEA_REUSE_TARGET_LAYERS,
  type FmeaReuseLink,
} from '../report/fmeaReuse';

interface Props {
  user: CtrUser;
  /** 跳到导入页（标准版不提供） */
  onOpenImport?: () => void;
}

interface FmeaFile {
  name: string;
  size: number;
  mtime: string;
  fullPath: string;
}

interface ProjectOption {
  id: string;
  name: string;
}

/**
 * 变更单对话框（《FMEA 库建立策略》7.3）：
 * manual = 手工发起；edit = 已发布条目强制变更单；void = 作废前变更说明。
 */
interface ChangeDialogState {
  mode: 'manual' | 'edit' | 'void';
  type: string;
  summary: string;
  impact: string;
  /** edit 模式：是否同时批准生效（仅批准人 / 库管理员可选） */
  autoApprove: boolean;
  /** edit 模式：保存前算出的字段差异预览 */
  diffs: FmeaChangeFieldDiff[];
  /** edit 模式：待保存的草稿（确认前不落盘） */
  draft?: FmeaDraft;
  error: string;
}

type SortBy = 'relevance' | 'risk' | 'latest' | 'cited';

/** 「从此条目派生」/「从模板新建」对话框（《FMEA 库建立策略》6.4 复用流程） */
interface ReuseDialogState {
  /** 复用来源条目（家族层 / 基础层模板） */
  source: FmeaRecord;
  layer: FmeaLayer;
  entryType: FmeaEntryType;
  relationType: string;
  linkedProject: string;
  confidentiality: FmeaConfidentiality;
  note: string;
  error: string;
}

/** 年份：编号优先，其次记录时间 */
function recordYear(rec: FmeaRecord): number {
  const m = rec.id.match(/FM-(\d{4})/i);
  return m ? Number(m[1]) : yearFromDate(rec.recordDate);
}

/** 老数据没有风险等级时按后果即时判定，不写回文件 */
function riskOf(rec: FmeaRecord): RiskLevel {
  return rec.riskLevel || deriveRiskLevel(rec);
}

/** 版本号：旧记录没有 version 字段时按修订号推导，仅用于展示 */
function recordVersion(rec: FmeaRecord): string {
  return normalizeFmeaVersion(rec.version) || deriveFmeaVersionFromRevision(rec.revision);
}

const RISK_RANK: Record<string, number> = { 高: 0, 中: 1, 低: 2, '': 3 };

/** 复审到期提醒窗口（天）：提醒条与「即将到期」筛选共用 */
const REVIEW_ALERT_DAYS = 30;

/** 归档时间显示：YYYY-MM-DD HH:mm（识别不了原样返回） */
function formatSavedAt(iso: string): string {
  const s = String(iso || '');
  return s.length >= 16 ? `${s.slice(0, 10)} ${s.slice(11, 16)}` : s || '—';
}

/** 附件大小显示：KB / MB */
function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  const kb = bytes / 1024;
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`;
}

function riskClass(level: RiskLevel): string {
  return level === '高' ? 'high' : level === '低' ? 'low' : 'mid';
}

function shortText(text: string, max = 60): string {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 把「原因 / 后果」拆成短句，最多 3 条，便于一屏读完 */
function bullets(text: string, max = 3): string[] {
  return String(text || '')
    .split(/[\n；;。]/)
    .map((s) => s.replace(/^\s*\d+[.、)]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, max);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 关键词高亮（同义词命中同样标黄） */
function highlight(text: string, terms: string[]) {
  if (!text || terms.length === 0) return text;
  const words = Array.from(new Set(terms.filter(Boolean))).sort((a, b) => b.length - a.length);
  if (!words.length) return text;
  const re = new RegExp(`(${words.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark className="fmea-hl" key={i}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

/** 本地日期 YYYY-MM-DD（复审到期 / 措施逾期判定用，避免 UTC 偏移） */
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** ISO 时间 → YYYY-MM-DD HH:mm（变更单时间展示） */
function fmtTime(at?: string): string {
  return at ? at.replace('T', ' ').slice(0, 16) : '—';
}

/** 复用关系类型的说明（未知类型返回空串） */
function relationHint(type: string): string {
  const meta = (FMEA_REUSE_RELATION_META as Record<string, { hint: string } | undefined>)[type];
  return meta?.hint || '';
}

/**
 * 触发 CSV 下载（自动加 BOM，Excel 打开中文不乱码）
 */
function downloadCsvBlob(text: string, fileName: string) {
  const blob = new Blob(['\ufeff' + text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * FMEA库检索（P1：分面筛选 + 同义词搜索 + 风险排序 + 一屏失效链）
 * 左侧四行卡片快速扫读，右侧摘要条、一句话结论、失效链、设计规避、措施与引用记录一屏展开。
 */
export function FmeaSearchPage({ user, onOpenImport }: Props) {
  const pane = usePaneResize({ defaultWidth: 360, min: 280, minRight: 380 });
  /** 当前用户的权限主体：角色 / 密级 / 项目范围缺省值由权限函数按账号角色推导（《FMEA 库建立策略》第 9 章） */
  const actor: FmeaActor = useMemo(
    () => ({
      username: user.username,
      role: user.role,
      fmeaRole: user.fmeaRole,
      clearance: user.clearance,
      fmeaScopes: user.fmeaScopes,
    }),
    [user.username, user.role, user.fmeaRole, user.clearance, user.fmeaScopes],
  );
  /** 今天（本地日期）：复审到期 / 措施逾期判定 */
  const today = todayIso();
  /** 审计日志里的操作人：优先显示姓名 */
  const operatorName = user.displayName || user.username;
  const [files, setFiles] = useState<FmeaFile[]>([]);
  const [reachable, setReachable] = useState<boolean | null>(null);
  const [cache, setCache] = useState<Record<string, FmeaRecord | null>>({});
  const [cacheBusy, setCacheBusy] = useState(false);
  const [keyword, setKeyword] = useState('');
  const [systemFilter, setSystemFilter] = useState('all');
  const [productFilter, setProductFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [riskFilter, setRiskFilter] = useState('all');
  const [apFilter, setApFilter] = useState<'all' | ApLevel | '未评分'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | FmeaStatus>('all');
  const [yearFilter, setYearFilter] = useState('all');
  // P0：库分层 / 条目类型 / 方法版本 / 密级 + 复审到期 / 措施逾期
  const [layerFilter, setLayerFilter] = useState('all');
  const [entryTypeFilter, setEntryTypeFilter] = useState('all');
  const [methodVersionFilter, setMethodVersionFilter] = useState('all');
  const [confidentialityFilter, setConfidentialityFilter] = useState('all');
  const [dueReviewOnly, setDueReviewOnly] = useState(false);
  /** 只看 30 天内即将到期（尚未到期）的条目 */
  const [dueSoonOnly, setDueSoonOnly] = useState(false);
  const [overdueActionOnly, setOverdueActionOnly] = useState(false);
  /** 只看有「审批中」变更单的条目 */
  const [pendingChangeOnly, setPendingChangeOnly] = useState(false);
  /** 变更单对话框：手工发起 / 已发布条目强制变更单 / 作废说明 */
  const [changeDialog, setChangeDialog] = useState<ChangeDialogState | null>(null);
  /** 派生对话框（家族层 / 模板 → 项目层 / 案例层） */
  const [reuseDialog, setReuseDialog] = useState<ReuseDialogState | null>(null);
  /** 「从模板新建」模板选择器（null = 未打开） */
  const [templatePicker, setTemplatePicker] = useState<{ keyword: string } | null>(null);
  /** 派生 / 套模板写入中 */
  const [reusing, setReusing] = useState(false);
  /** 新条目写入后待选中的文件路径（等文件列表刷新到位再选中） */
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);
  /** 驳回原因输入（按变更单下标展开） */
  const [rejectDraft, setRejectDraft] = useState<{ index: number; reason: string } | null>(null);
  /** 操作日志：动作筛选 / 关键字 / 是否展开全部（默认最近 20 条） */
  const [auditAction, setAuditAction] = useState('all');
  const [auditKeyword, setAuditKeyword] = useState('');
  const [auditShowAll, setAuditShowAll] = useState(false);
  const [view, setView] = useState<'tree' | 'worksheet'>('tree');
  const [openSys, setOpenSys] = useState<Record<string, boolean>>({}); // 工作表系统展开状态
  const [openFam, setOpenFam] = useState<Record<string, boolean>>({}); // 工作表 family 展开状态
  const [wsSelected, setWsSelected] = useState<string[]>([]); // 工作表多选（记录 id）
  const [wsBusy, setWsBusy] = useState(false); // 批量状态推进执行中
  /** 词表归并预览（确认弹窗）：列出将变更的主词 */
  const [mergePreview, setMergePreview] = useState<{
    label: string;
    recs: FmeaRecord[];
    items: Array<{
      id: string;
      part: string;
      selected: boolean;
      mode?: { from: string; to: string };
      cause?: { from: string; to: string };
      effect?: { from: string; to: string };
    }>;
    unmatched: number;
  } | null>(null);
  const [sortBy, setSortBy] = useState<SortBy>('relevance');
  /** P2：KPI 看板（区块形式展开在筛选条下方） */
  const [showKpi, setShowKpi] = useState(false);
  /** 旧版本只读归档：当前条目的历史版本清单 */
  const [historyList, setHistoryList] = useState<FmeaHistoryEntry[]>([]);
  /** 只读预览中的历史版本快照 */
  const [versionPreview, setVersionPreview] = useState<{ entry: FmeaHistoryEntry; record: FmeaRecord } | null>(null);
  const [versionBusy, setVersionBusy] = useState(false);
  /** 审核 / 批准意见输入（两级签核共用） */
  const [signoffOpinion, setSignoffOpinion] = useState('');
  /** 我的待办面板（到期 / 逾期 / 待签核） */
  const [showTodos, setShowTodos] = useState(false);
  /** 变更生效通知（我是引用人） */
  const [notices, setNotices] = useState<FmeaNoticeItem[]>([]);
  /** 回收站（删除的条目保留，可恢复） */
  const [showRecycle, setShowRecycle] = useState(false);
  const [recycleEntries, setRecycleEntries] = useState<FmeaRecycleEntry[]>([]);
  const [recycleBusy, setRecycleBusy] = useState('');
  /** 导出登记 / 水印 / 复核 */
  const [exportReq, setExportReq] = useState<{
    kind: string;
    rows: FmeaRecord[];
    run: (meta: ExportWatermarkMeta) => Promise<void>;
  } | null>(null);
  const [exportPurpose, setExportPurpose] = useState(EXPORT_PURPOSES[0]);
  const [exportRecipient, setExportRecipient] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [showExportLog, setShowExportLog] = useState(false);
  const [exportLogs, setExportLogs] = useState<FmeaExportLog[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<FmeaDraft | null>(null);
  const [editIssues, setEditIssues] = useState<string[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [citeProjectId, setCiteProjectId] = useState('');
  /** 引用说明：用于哪个零部件 / 为什么引用 */
  const [citeNote, setCiteNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 2600);
  }, []);

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const ping = await api.db.ping();
      setReachable(ping.reachable);
      const res = await api.db.list({ libType: 'fmea' });
      if (res.ok) setFiles(res.files || []);
      else setError(res.message || '读取 FMEA 库失败');
    } catch (e) {
      setError(`读取 FMEA 库失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 引用到项目需要项目列表
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await api.project.list(user.id);
        if (!cancelled) setProjects((list || []).map((p) => ({ id: p.id, name: p.name })));
      } catch {
        // 项目列表读取失败不影响检索
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user.id]);

  // 文件名之外的信息都在 Parquet 里，进页面后分批读取并缓存（每次 6 个，避免 UNC 并发过多）
  useEffect(() => {
    const todo = files.filter((f) => !(f.fullPath in cache));
    if (!todo.length) return;
    let cancelled = false;
    setCacheBusy(true);
    (async () => {
      for (let i = 0; i < todo.length; i += 6) {
        const batch = todo.slice(i, i + 6);
        const part = await Promise.all(
          batch.map(async (f) => {
            try {
              const res = await api.db.readText({ fullPath: f.fullPath });
              return [f.fullPath, res.ok && res.text ? parseFmeaRecord(res.text) : null] as const;
            } catch {
              return [f.fullPath, null] as const;
            }
          }),
        );
        if (cancelled) return;
        setCache((prev) => {
          const next = { ...prev };
          part.forEach(([k, v]) => {
            next[k] = v;
          });
          return next;
        });
      }
      if (!cancelled) setCacheBusy(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [files, cache]);

  const allLoaded = useMemo(
    () =>
      files
        .map((file) => ({ file, rec: cache[file.fullPath] }))
        .filter((x): x is { file: FmeaFile; rec: FmeaRecord } => !!x.rec),
    [files, cache],
  );

  /** 超出当前用户密级范围、不予显示的条数（用于列表上方提示） */
  const hiddenByClearance = useMemo(
    () => allLoaded.filter(({ rec }) => !canViewIgnoringScope(rec, actor)).length,
    [allLoaded, actor],
  );

  /** 密级允许查看、但落在项目 / 产线范围外被隐藏的条数 */
  const hiddenByScope = useMemo(
    () =>
      allLoaded.filter(({ rec }) => canViewIgnoringScope(rec, actor) && !isRecordInScope(rec, actor)).length,
    [allLoaded, actor],
  );

  /** 密级可见性过滤：后续分面、检索、导出都只看得到可见记录 */
  const loaded = useMemo(
    () => allLoaded.filter(({ rec }) => canView(rec, actor)),
    [allLoaded, actor],
  );

  /** 分面计数：按出现次数排序，便于快速判断库内主要系统与产品大类 */
  const facetCounts = useCallback((get: (rec: FmeaRecord) => string) => {
    const map = new Map<string, number>();
    for (const { rec } of loaded) {
      const key = get(rec).trim() || '未填写';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh'));
  }, [loaded]);

  const systems = useMemo(() => facetCounts((r) => r.system), [facetCounts]);
  const products = useMemo(() => facetCounts((r) => r.productCategory), [facetCounts]);
  const categories = useMemo(() => facetCounts((r) => r.failureCategory), [facetCounts]);
  const riskCounts = useMemo(() => facetCounts((r) => riskOf(r)), [facetCounts]);
  const apCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const { rec } of loaded) {
      const k = rec.apLevel || '未评分';
      map.set(k, (map.get(k) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => {
      const rank = (k: string) => (k === 'H' ? 0 : k === 'M' ? 1 : k === 'L' ? 2 : 3);
      return rank(a[0]) - rank(b[0]) || b[1] - a[1];
    });
  }, [loaded]);

  /** 状态分布：固定按 8 态顺序展示（只显示有数据的） */
  const statusCounts = useMemo(() => {
    const map = new Map<FmeaStatus, number>();
    for (const { rec } of loaded) {
      const k = (rec.status || 'draft') as FmeaStatus;
      map.set(k, (map.get(k) || 0) + 1);
    }
    return FMEA_STATUS_ORDER.map((s) => [s, map.get(s) || 0] as [FmeaStatus, number]).filter(
      ([, n]) => n > 0,
    );
  }, [loaded]);

  /** P0：库属性分面（层级 / 条目类型 / 方法版本 / 密级） */
  const layers = useMemo(() => facetCounts((r) => r.layer), [facetCounts]);
  const entryTypes = useMemo(() => facetCounts((r) => r.entryType), [facetCounts]);
  const methodVersions = useMemo(() => facetCounts((r) => r.methodVersion), [facetCounts]);
  const confidentialities = useMemo(() => facetCounts((r) => r.confidentiality), [facetCounts]);

  /** 复审到期 / 措施逾期的条目数（用于筛选项计数） */
  const dueReviewCount = useMemo(() => {
    const today = todayIso();
    return loaded.filter(({ rec }) => isReviewDue(rec, today)).length;
  }, [loaded]);
  /** 30 天内即将到期（尚未到期）的条目数 */
  const dueSoonCount = useMemo(() => {
    const today = todayIso();
    return loaded.filter(({ rec }) => isReviewSoon(rec, today, REVIEW_ALERT_DAYS)).length;
  }, [loaded]);
  /** 复审提醒（已到期 + 窗口内到期）：顶部提醒条与 KPI 卡片共用口径 */
  const reviewAlerts = useMemo(
    () => fmeaReviewAlerts(loaded.map(({ rec }) => rec), undefined, REVIEW_ALERT_DAYS),
    [loaded],
  );
  /** 失效链归组索引：记录编号 → 链号 / 组内链数 / 同组其它编号 */
  const chainInfo = useMemo(
    () => groupFmeaChains(loaded.map(({ rec }) => rec)).index,
    [loaded],
  );
  const overdueActionCount = useMemo(() => {
    const today = todayIso();
    return loaded.filter(({ rec }) => isActionOverdue(rec, today)).length;
  }, [loaded]);
  /** 存在「审批中」变更单的条目数（用于筛选项计数） */
  const pendingChangeTotal = useMemo(
    () => loaded.filter(({ rec }) => hasPendingChange(rec.changes)).length,
    [loaded],
  );

  /** P2：复用统计（只看可见条目）——编号 → 被复用次数、被复用总次数、家族层与模板条目数 */
  const reuseCounts = useMemo(() => countReusedMap(loaded.map(({ rec }) => rec)), [loaded]);
  const reusedTotal = useMemo(
    () => Object.values(reuseCounts).reduce((n, v) => n + v, 0),
    [reuseCounts],
  );
  const familyLayerCount = useMemo(
    () => loaded.filter(({ rec }) => rec.layer === '家族层').length,
    [loaded],
  );
  const templateCount = useMemo(
    () => loaded.filter(({ rec }) => rec.entryType === '模板').length,
    [loaded],
  );

  /** 「从模板新建」候选：模板类 / 基础层条目，支持关键字过滤 */
  const templateCandidates = useMemo(() => {
    const kw = (templatePicker?.keyword || '').trim().toLowerCase();
    return loaded
      .map(({ rec }) => rec)
      .filter((rec) => isTemplateSource(rec) && canCreateFromTemplate(rec, actor))
      .filter(
        (rec) =>
          !kw ||
          [rec.id, rec.failureMode, rec.part, rec.machine, rec.family, rec.scope, rec.failureCause].some((v) =>
            String(v || '').toLowerCase().includes(kw),
          ),
      )
      .sort((a, b) => a.id.localeCompare(b.id));
  }, [loaded, actor, templatePicker?.keyword]);

  const years = useMemo(
    () => Array.from(new Set(loaded.map((x) => recordYear(x.rec)))).sort((a, b) => b - a),
    [loaded],
  );

  const query = keyword.trim();
  const queryTerms = useMemo(() => (query ? expandFmeaTerms(query) : []), [query]);

  const filtered = useMemo(() => {
    const today = todayIso();
    const scored = loaded.map(({ file, rec }) => {
      const hit = query ? scoreFmeaRecord(rec, query) : { score: 0, terms: [] as string[] };
      return { file, rec, score: hit.score, risk: riskOf(rec), year: recordYear(rec) };
    });
    const list = scored
      .filter((x) => (!query ? true : x.score > 0))
      .filter((x) => (systemFilter === 'all' ? true : (x.rec.system.trim() || '未填写') === systemFilter))
      .filter((x) => (productFilter === 'all' ? true : (x.rec.productCategory.trim() || '未填写') === productFilter))
      .filter((x) =>
        categoryFilter === 'all' ? true : (x.rec.failureCategory.trim() || '未填写') === categoryFilter,
      )
      .filter((x) => (riskFilter === 'all' ? true : x.risk === riskFilter))
      .filter((x) =>
        apFilter === 'all' ? true : apFilter === '未评分' ? !x.rec.apLevel : x.rec.apLevel === apFilter,
      )
      .filter((x) => (statusFilter === 'all' ? true : (x.rec.status || 'draft') === statusFilter))
      .filter((x) => (yearFilter === 'all' ? true : x.year === Number(yearFilter)))
      .filter((x) => (layerFilter === 'all' ? true : (x.rec.layer || '案例层') === layerFilter))
      .filter((x) => (entryTypeFilter === 'all' ? true : (x.rec.entryType || '案例') === entryTypeFilter))
      .filter((x) =>
        methodVersionFilter === 'all' ? true : (x.rec.methodVersion || '企业旧版') === methodVersionFilter,
      )
      .filter((x) =>
        confidentialityFilter === 'all' ? true : (x.rec.confidentiality || '内部') === confidentialityFilter,
      )
      .filter((x) => (dueReviewOnly ? isReviewDue(x.rec, today) : true))
      .filter((x) => (dueSoonOnly ? isReviewSoon(x.rec, today, REVIEW_ALERT_DAYS) : true))
      .filter((x) => (overdueActionOnly ? isActionOverdue(x.rec, today) : true))
      .filter((x) => (pendingChangeOnly ? hasPendingChange(x.rec.changes) : true));

    return list.sort((a, b) => {
      if (sortBy === 'risk') {
        return (RISK_RANK[a.risk] ?? 3) - (RISK_RANK[b.risk] ?? 3) || b.year - a.year;
      }
      if (sortBy === 'cited') {
        return b.rec.citations.length - a.rec.citations.length || b.year - a.year;
      }
      if (sortBy === 'latest') {
        return b.year - a.year || b.rec.id.localeCompare(a.rec.id);
      }
      if (query) return b.score - a.score || (RISK_RANK[a.risk] ?? 3) - (RISK_RANK[b.risk] ?? 3);
      return b.year - a.year || b.rec.id.localeCompare(a.rec.id);
    });
  }, [loaded, query, systemFilter, productFilter, categoryFilter, riskFilter, apFilter, statusFilter, yearFilter, sortBy, layerFilter, entryTypeFilter, methodVersionFilter, confidentialityFilter, dueReviewOnly, dueSoonOnly, overdueActionOnly, pendingChangeOnly]);

  // 项目 FMEA 工作表：从 filtered 记录聚合（系统→产品族→部件 + AP 汇总）
  const worksheet = useMemo(
    () => buildWorksheet(filtered.map((x) => x.rec)),
    [filtered],
  );

  /** KPI 看板入参：当前筛选后的可见条目（已按密级过滤） */
  const kpiRecords = useMemo(() => filtered.map((x) => x.rec), [filtered]);

  /** 我的待办：复审到期 / 临近、措施逾期、待我签核；逾期超 30 天标为「已升级」 */
  const myTodos = useMemo(
    () => collectFmeaTodos(kpiRecords, actor, today, { warnDays: REVIEW_ALERT_DAYS, escalateDays: 30 }),
    [kpiRecords, actor, today],
  );
  const todoSummary = useMemo(() => fmeaTodoSummary(myTodos), [myTodos]);

  /** 每次进入页面推送一次桌面通知（同一会话同一天只推一次，避免打扰） */
  useEffect(() => {
    if (!myTodos.length) return;
    const key = `fmea-todo-notified-${today}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, '1');
    const s = fmeaTodoSummary(myTodos);
    const body =
      `复审到期 ${s.reviewDue} · ${REVIEW_ALERT_DAYS} 天内 ${s.reviewSoon} · 措施逾期 ${s.actionOverdue} · 待签核 ${s.approvals}` +
      (s.escalated ? `（已升级 ${s.escalated} 项）` : '');
    void api.fmea.reminderNotify({ title: `FMEA 待办提醒：${s.total} 项`, body });
    void api.fmea.reminderLog({
      kind: '自动提醒',
      ids: myTodos.map((t) => t.id),
      escalated: myTodos.filter((t) => t.escalated).map((t) => t.id),
    });
    showToast(`您有 ${s.total} 项 FMEA 待办，已推送桌面提醒`);
  }, [myTodos, today]);

  /** 拉取「我是引用人」的变更生效通知 */
  const reloadNotices = useCallback(async () => {
    try {
      const res = await api.fmea.notices({ username: user.username });
      setNotices(res.ok ? res.notices || [] : []);
    } catch {
      // 通知读取失败不影响检索主流程
    }
  }, [user.username]);

  useEffect(() => {
    void reloadNotices();
  }, [reloadNotices]);

  const noticeUnread = useMemo(() => countUnreadNotices(notices), [notices]);

  /** 变更生效通知：按引用记录通知使用人（无引用 / 只有自己引用时不通知） */
  const notifyChangeSubscribers = async (next: FmeaRecord, prevVersion: string, action: string) => {
    const draft = buildChangeNotice(next, {
      action,
      prevVersion,
      actor: user.username,
      at: new Date().toISOString(),
    });
    if (!draft) return;
    const res = await api.fmea.noticePublish({
      notice: { ...draft, projects: Array.from(new Set(draft.recipients.flatMap((r) => r.projects))) },
    });
    if (res.ok && res.recipients) {
      showToast(`已通知 ${res.recipients} 位引用人（${action}）`);
      void reloadNotices();
    }
  };

  /** 变更通知标记已读 */
  const markNoticesRead = async () => {
    const res = await api.fmea.noticeRead({ username: user.username, ids: [] });
    if (res.ok) {
      await reloadNotices();
      showToast('变更通知已标记为已读');
    }
  };

  /** 复制提醒文案（发群 / 邮件），并留痕 */
  const copyTodoText = async () => {    const text = fmeaTodoText(myTodos, today);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast('提醒文案已复制，可直接粘贴到群 / 邮件');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
    void api.fmea.reminderLog({
      kind: '复制提醒',
      ids: myTodos.map((t) => t.id),
      escalated: myTodos.filter((t) => t.escalated).map((t) => t.id),
    });
  };

  /** 手动再推一次桌面通知（逾期升级项会写进提醒留痕） */
  const pushTodoNotify = async () => {
    if (!myTodos.length) return;
    const s = fmeaTodoSummary(myTodos);
    const res = await api.fmea.reminderNotify({
      title: `FMEA 待办提醒：${s.total} 项`,
      body: fmeaTodoText(myTodos, today).split('\n').slice(0, 4).join('\n'),
    });
    showToast(res.ok ? '已推送桌面提醒' : res.message || '推送失败');
    void api.fmea.reminderLog({
      kind: '手动推送',
      ids: myTodos.map((t) => t.id),
      escalated: myTodos.filter((t) => t.escalated).map((t) => t.id),
    });
  };

  const wsSelectedSet = useMemo(() => new Set(wsSelected), [wsSelected]);

  /** 当前勾选条目中，各目标状态可推进的数量（用于按钮可用性与计数；已按角色权限过滤） */
  const wsBatchTargets = useMemo(() => {
    const counts = FMEA_STATUS_ORDER.reduce(
      (acc, s) => ({ ...acc, [s]: 0 }),
      {} as Record<FmeaStatus, number>,
    );
    for (const id of wsSelected) {
      const entry = loaded.find((x) => x.rec.id === id);
      if (!entry) continue;
      for (const t of allowedNextStatuses((entry.rec.status || 'draft') as FmeaStatus)) {
        if (!canChangeStatus(entry.rec, actor, t)) continue;
        counts[t]++;
      }
    }
    return counts;
  }, [wsSelected, loaded, actor]);

  // 展开全部系统（首次进入工作表时）
  useEffect(() => {
    if (view !== 'worksheet') return;
    const init: Record<string, boolean> = {};
    for (const sg of worksheet.systems) {
      init[sg.systemKey] = true;
      for (const fg of sg.families) init[`${sg.systemKey}>>${fg.majorKey}`] = true;
    }
    setOpenSys(init);
    setOpenFam(init);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  /** 产品结构树：系统 → 大类 → 小类 → 紧相关的 FMEA 案例（默认只展开系统） */
  const tree = useMemo(() => {
    const systems = new Map<
      string,
      {
        label: string;
        count: number;
        majors: Map<
          string,
          { label: string; count: number; minors: Map<string, { label: string; items: typeof filtered }> }
        >;
      }
    >();
    const systemLabel = (rec: FmeaRecord) => {
      const v = (rec.system || '').trim();
      if (!v) return '未分类系统';
      if (v === '自定义') return '自定义';
      return v;
    };
    for (const item of filtered) {
      const sys = systemLabel(item.rec);
      const major = productMajorOf(item.rec);
      const minor = productMinorOf(item.rec) || '未细分';
      let s = systems.get(sys);
      if (!s) {
        s = { label: sys, count: 0, majors: new Map() };
        systems.set(sys, s);
      }
      s.count++;
      let m = s.majors.get(major);
      if (!m) {
        m = { label: major, count: 0, minors: new Map() };
        s.majors.set(major, m);
      }
      m.count++;
      let mn = m.minors.get(minor);
      if (!mn) {
        mn = { label: minor, items: [] };
        m.minors.set(minor, mn);
      }
      mn.items.push(item);
    }
    const labelRank = (k: string) => {
      if (k === '未分类系统') return 2;
      if (k === '自定义') return 3;
      return 1; // 固定选项排前面
    };
    return Array.from(systems.entries())
      .sort((a, b) => labelRank(a[0]) - labelRank(b[0]) || a[0].localeCompare(b[0], 'zh'))
      .map(([sysKey, s]) => ({
        key: sysKey,
        label: s.label,
        count: s.count,
        majors: Array.from(s.majors.entries())
          .sort((a, b) => classCode(a[0]).localeCompare(classCode(b[0])) || a[0].localeCompare(b[0], 'zh'))
          .map(([mk, m]) => ({
            key: mk,
            label: m.label,
            count: m.count,
            minors: Array.from(m.minors.entries())
              .sort((a, b) => classCode(a[0]).localeCompare(classCode(b[0])) || a[0].localeCompare(b[0], 'zh'))
              .map(([nk, n]) => ({ key: nk, label: n.label, items: n.items })),
          })),
      }));
  }, [filtered]);

  const [openNodes, setOpenNodes] = useState<Set<string>>(new Set());

  const toggleNode = (key: string) =>
    setOpenNodes((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const collapseAll = () => setOpenNodes(new Set());
  const expandAll = () => {
    const next = new Set<string>();
    tree.forEach((sys) => {
      next.add(`system|${sys.key}`);
      sys.majors.forEach((m) => {
        next.add(`major|${sys.key}|${m.key}`);
        m.minors.forEach((mn) => next.add(`minor|${sys.key}|${m.key}|${mn.key}`));
      });
    });
    setOpenNodes(next);
  };

  const selected = selectedPath ? loaded.find((x) => x.file.fullPath === selectedPath) ?? null : null;
  const record = selected?.rec ?? null;

  /** 按编号切换到另一条记录（同组失效链之间跳转用） */
  const selectRecordById = (id: string) => {
    const target = loaded.find((x) => x.rec.id === id);
    if (!target) return;
    setSelectedPath(target.file.fullPath);
    setEditDraft(null);
    setEditIssues([]);
    clearUnsaved();
  };

  /** 旧版本只读归档：切换条目时刷新其历史版本清单（_history 目录内的快照） */
  useEffect(() => {
    const fileName = selected?.file.name;
    if (!fileName) {
      setHistoryList([]);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await api.fmea.history({ fileName });
        if (!cancelled) setHistoryList(res.ok ? res.entries || [] : []);
      } catch {
        if (!cancelled) setHistoryList([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selected?.file.name, selected?.rec.revision, selected?.rec.version]);

  /** 打开某个历史版本的只读快照（密级不足时拦截） */
  const openVersion = async (entry: FmeaHistoryEntry) => {
    if (versionBusy) return;
    setVersionBusy(true);
    try {
      const res = await api.fmea.historyRead({ path: entry.path });
      if (!res.ok || !res.record) {
        showToast(res.message || '历史版本读取失败');
        return;
      }
      const snap = parseFmeaRecord(JSON.stringify(res.record));
      if (!snap) {
        showToast('历史版本解析失败');
        return;
      }
      if (!canView(snap, actor)) {
        showToast('该历史版本超出您的密级范围');
        return;
      }
      setVersionPreview({ entry, record: snap });
    } catch (e) {
      showToast(`历史版本读取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setVersionBusy(false);
    }
  };

  /** 本条目的复用来源关系（reuseLinks）与派生 / 引用本条的条目 */
  const reuseLinks: FmeaReuseLink[] = record?.reuseLinks || [];
  const reusedBy = useMemo(
    () => (record ? reusedByOf(loaded.map((x) => x.rec), record.id) : []),
    [loaded, record],
  );

  // 派生 / 套模板写入后：等文件列表刷新到位再选中新条目
  useEffect(() => {
    if (!pendingSelect) return;
    if (!files.some((f) => f.fullPath === pendingSelect)) return;
    setSelectedPath(pendingSelect);
    setPendingSelect(null);
    setEditDraft(null);
    setEditIssues([]);
    clearUnsaved();
  }, [files, pendingSelect]);

  // 列表刷新后（如升版保存）保持选中
  useEffect(() => {
    if (!selectedPath) return;
    if (!files.some((f) => f.fullPath === selectedPath)) setSelectedPath(null);
  }, [files, selectedPath]);

  // 切换条目时重置「操作日志」的筛选与展开状态
  useEffect(() => {
    setAuditAction('all');
    setAuditKeyword('');
    setAuditShowAll(false);
  }, [selectedPath]);

  /** 有查询词或筛选条件时，自动展开所有命中记录所在的层级（系统→大类→小类），
   *  避免用户手动一层层点开才能看到检索结果；保留已手动展开的节点不关闭 */
  useEffect(() => {
    const hasFilterNow =
      !!query ||
      systemFilter !== 'all' ||
      productFilter !== 'all' ||
      categoryFilter !== 'all' ||
      riskFilter !== 'all' ||
      apFilter !== 'all' ||
      statusFilter !== 'all' ||
      yearFilter !== 'all' ||
      layerFilter !== 'all' ||
      entryTypeFilter !== 'all' ||
      methodVersionFilter !== 'all' ||
      confidentialityFilter !== 'all' ||
      dueReviewOnly ||
      dueSoonOnly ||
      overdueActionOnly ||
      pendingChangeOnly;
    if (!hasFilterNow) return;
    const next = new Set(openNodes);
    for (const item of filtered) {
      const rec = item.rec;
      const sys = (rec.system || '').trim() || '未分类系统';
      const major = productMajorOf(rec);
      const minor = productMinorOf(rec) || '未细分';
      next.add(`system|${sys}`);
      next.add(`major|${sys}|${major}`);
      next.add(`minor|${sys}|${major}|${minor}`);
    }
    if (next.size !== openNodes.size) setOpenNodes(next);
  }, [filtered, query, systemFilter, productFilter, categoryFilter, riskFilter, apFilter, statusFilter, yearFilter, openNodes, layerFilter, entryTypeFilter, methodVersionFilter, confidentialityFilter, dueReviewOnly, overdueActionOnly, pendingChangeOnly]);

  // 所选项目默认取第一个，减少一次操作
  useEffect(() => {
    if (!citeProjectId && projects.length) setCiteProjectId(projects[0].id);
  }, [projects, citeProjectId]);

  const patchCache = useCallback((fullPath: string, rec: FmeaRecord) => {
    setCache((prev) => ({ ...prev, [fullPath]: rec }));
  }, []);

  /** 把审计条目并入记录（不改原对象），写盘由调用方负责 */
  const withAudit = (rec: FmeaRecord, entries: FmeaAuditEntry | FmeaAuditEntry[]): FmeaRecord => ({
    ...rec,
    auditLog: appendAudit(rec, entries),
  });

  /** 编辑保存的审计条目：逐字段「修改」+ 一条「升版」汇总（修订号 / 版本变化写入备注） */
  const editAuditEntries = (prev: FmeaRecord, draft: FmeaDraft, next: FmeaRecord): FmeaAuditEntry[] => [
    ...diffAuditEntries(prev, draft, operatorName),
    newAuditEntry({
      by: operatorName,
      action: '升版',
      version: next.version,
      note: `第 ${prev.revision} 次 → 第 ${next.revision} 次修订，版本 ${recordVersion(prev)} → ${next.version}`,
    }),
  ];

  /** 变更单各环节的审计条目：按最终状态补全申请 / 审批 / 生效 / 驳回（备注带变更单号） */
  const changeAuditEntries = (change: FmeaChange): FmeaAuditEntry[] => {
    const entries: FmeaAuditEntry[] = [
      newAuditEntry({
        by: operatorName,
        action: '变更申请',
        note: `变更单 ${change.changeNo}（${change.type}）`,
      }),
    ];
    if (change.status === '审批中') {
      entries.push(
        newAuditEntry({ by: operatorName, action: '变更审批', note: `变更单 ${change.changeNo} 提交审批` }),
      );
    } else if (change.status === '已批准' || change.status === '已生效') {
      entries.push(
        newAuditEntry({ by: operatorName, action: '变更审批', note: `变更单 ${change.changeNo} 批准` }),
      );
    } else if (change.status === '已驳回') {
      entries.push(
        newAuditEntry({ by: operatorName, action: '变更驳回', note: `变更单 ${change.changeNo} 驳回` }),
      );
    }
    if (change.status === '已生效') {
      entries.push(
        newAuditEntry({ by: operatorName, action: '变更生效', note: `变更单 ${change.changeNo} 生效` }),
      );
    }
    return entries;
  };

  /**
   * 导出后回写「导出」审计：只处理勾选且可编辑的条目，
   * 写回失败静默忽略（不阻断导出结果），返回记录成功的条数。
   */
  const auditExported = async (recs: FmeaRecord[]): Promise<number> => {
    let ok = 0;
    for (const rec of recs) {
      if (!wsSelected.includes(rec.id) || !canEdit(rec, actor)) continue;
      const entry = loaded.find((x) => x.rec.id === rec.id);
      if (!entry) continue;
      try {
        const next = withAudit(
          rec,
          newAuditEntry({ by: operatorName, action: '导出', version: recordVersion(rec), note: 'CSV 导出' }),
        );
        const res = await api.fmea.write({ record: next, fileName: entry.file.name, overwrite: true });
        if (!res.ok) continue;
        patchCache(entry.file.fullPath, next);
        ok++;
      } catch {
        // 审计写回失败不影响导出结果
      }
    }
    return ok;
  };

  /** 工作表多选：切换单条 */
  const toggleWsSelected = (id: string) =>
    setWsSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  /** 批量切换某一组（按部件表格） */
  const toggleWsGroup = (ids: string[]) => {
    setWsSelected((prev) => {
      const allIn = ids.length > 0 && ids.every((id) => prev.includes(id));
      return allIn ? prev.filter((id) => !ids.includes(id)) : Array.from(new Set([...prev, ...ids]));
    });
  };

  /** 导出登记：填用途与接收方 → 写登记 → 下载带水印的 CSV */
  const beginExport = (
    kind: string,
    rows: FmeaRecord[],
    run: (meta: ExportWatermarkMeta) => Promise<void>,
  ) => {
    if (!rows.length) {
      showToast('没有可导出的条目');
      return;
    }
    setExportReq({ kind, rows, run });
    setExportPurpose(EXPORT_PURPOSES[0]);
    setExportRecipient('');
  };

  /** 导出登记清单 */
  const reloadExportLogs = useCallback(async () => {
    try {
      const res = await api.fmea.exportLogs();
      setExportLogs(res.ok ? res.logs || [] : []);
    } catch {
      // 导出登记读取失败不影响检索
    }
  }, []);

  useEffect(() => {
    void reloadExportLogs();
  }, [reloadExportLogs]);

  /** 待复核的导出条数 */
  const exportPending = useMemo(() => countPendingExportLogs(exportLogs), [exportLogs]);

  /** 确认导出：登记成功后按水印元信息下载 */
  const confirmExport = async () => {
    if (!exportReq || exportBusy) return;
    if (!exportPurpose.trim()) {
      showToast('请选择或填写导出用途');
      return;
    }
    if (!exportRecipient.trim()) {
      showToast('请填写接收方（部门 / 客户 / 供应商）');
      return;
    }
    const meta: ExportWatermarkMeta = {
      by: `${operatorName}（${user.username}）`,
      at: new Date().toISOString(),
      confidentiality: maxConfidentialityOf(exportReq.rows),
      platform: `${BRAND.productName} v${BRAND.version}`,
      kind: exportReq.kind,
      purpose: exportPurpose.trim(),
      recipient: exportRecipient.trim(),
    };
    const log = buildExportLog(meta, exportReq.rows);
    setExportBusy(true);
    try {
      const res = await api.fmea.exportLog({ log });
      if (!res.ok) {
        showToast(res.message || '导出登记失败，已中止导出');
        return;
      }
      await exportReq.run(meta);
      setExportReq(null);
      void reloadExportLogs();
      showToast(
        log.needsApproval
          ? `已导出并登记（${log.count} 条 · ${log.maxConfidentiality}），待库管理员复核`
          : `已导出并登记（${log.count} 条）`,
      );
    } catch (e) {
      showToast(`导出失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setExportBusy(false);
    }
  };

  /** 复核导出：批准 / 驳回（库管理员、批准人） */
  const reviewExport = async (id: string, decision: '批准' | '驳回') => {
    const res = await api.fmea.exportReview({ id, decision, by: user.username });
    showToast(res.ok ? `已${decision}该导出` : res.message || '复核失败');
    if (res.ok) await reloadExportLogs();
  };

  /** 批量导出所选条目为 CSV（保持工作表分组顺序，含中文+英文双表头；超出密级的条目跳过） */
  const exportSelectedCsv = async () => {
    const ids = new Set(wsSelected);
    const picked = filtered.filter((x) => ids.has(x.rec.id));
    if (!picked.length) {
      showToast('请先勾选条目');
      return;
    }
    const rows = picked.filter((x) => canExport(x.rec, actor)).map((x) => x.rec);
    if (!rows.length) {
      showToast('当前密级不允许导出');
      return;
    }
    const skipped = picked.length - rows.length;
    beginExport('所选条目', rows, async (meta) => {
      downloadCsvBlob(
        withExportWatermark(worksheetToCsv(buildWorksheet(rows), reuseCounts), meta),
        `FMEA-所选${rows.length}条-${meta.at.slice(0, 10)}.csv`,
      );
      // 审计留痕：只对勾选且可编辑的条目写「导出」，失败不影响已完成的导出
      const audited = await auditExported(rows);
      if (skipped || audited) {
        showToast(
          `已导出所选 ${rows.length} 条` +
            (skipped ? `，${skipped} 条超出密级未导出` : '') +
            (audited ? `，审计已记录 ${audited} 条` : ''),
        );
      }
    });
  };

  /** 导出全部（工作表视图）：超出密级的条目跳过，导出成功后为勾选且可编辑的条目写「导出」审计 */
  const exportAllCsv = async () => {
    const rows = filtered.filter((x) => canExport(x.rec, actor)).map((x) => x.rec);
    if (!rows.length) {
      showToast('当前密级不允许导出');
      return;
    }
    const skipped = filtered.length - rows.length;
    beginExport('工作表', rows, async (meta) => {
      downloadCsvBlob(
        withExportWatermark(worksheetToCsv(buildWorksheet(rows), reuseCounts), meta),
        `FMEA-工作表-${meta.at.slice(0, 10)}.csv`,
      );
      const audited = await auditExported(rows);
      if (skipped || audited) {
        showToast(
          `已导出 ${rows.length} 条` +
            (skipped ? `，${skipped} 条超出密级未导出` : '') +
            (audited ? `，审计已记录 ${audited} 条` : ''),
        );
      }
    });
  };

  /**
   * 打开词表归并预览：先算出会变更的主词，用户确认后才写盘。
   */
  const openMergePreview = (label: string, recs: FmeaRecord[]) => {
    if (wsBusy || recs.length === 0) return;
    let unmatched = 0;
    const items: NonNullable<typeof mergePreview>['items'] = [];
    for (const rec of recs) {
      const { record, changedFields } = applyMasterVocabulary(rec);
      if (!changedFields.length) {
        if (!record.failureModeMaster) unmatched++;
        continue;
      }
      items.push({
        id: rec.id,
        part: rec.part || rec.productSubCategory || rec.system || '未分类',
        selected: true,
        mode: changedFields.includes('failureModeMaster')
          ? { from: rec.failureModeMaster || rec.failureMode, to: record.failureModeMaster }
          : undefined,
        cause: changedFields.includes('failureCauseMaster')
          ? { from: rec.failureCauseMaster || rec.failureCause, to: record.failureCauseMaster }
          : undefined,
        effect: changedFields.includes('failureEffectMaster')
          ? { from: rec.failureEffectMaster || rec.failureEffect, to: record.failureEffectMaster }
          : undefined,
      });
    }
    setMergePreview({ label, recs, items, unmatched });
  };

  /** 勾选 / 取消勾选预览中的某条变更 */
  const toggleMergeItem = (id: string) => {
    setMergePreview((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.map((it) => (it.id === id ? { ...it, selected: !it.selected } : it)),
          }
        : prev,
    );
  };

  /** 全选 / 全不选 */
  const setAllMergeSelected = (selected: boolean) => {
    setMergePreview((prev) =>
      prev ? { ...prev, items: prev.items.map((it) => ({ ...it, selected })) } : prev,
    );
  };

  /**
   * 只应用勾选的归并项：逐条合并所选字段的变更，未勾选的字段保持原值。
   */
  const confirmMergeSelection = async () => {
    const p = mergePreview;
    if (!p) return;
    const picked = p.items.filter((it) => it.selected);
    setMergePreview(null);
    if (!picked.length) return;

    const targets: Array<{ rec: FmeaRecord; next: FmeaRecord }> = [];
    for (const it of picked) {
      const rec = p.recs.find((r) => r.id === it.id);
      if (!rec) continue;
      const next: FmeaRecord = { ...rec };
      if (it.mode) next.failureModeMaster = it.mode.to as typeof rec.failureModeMaster;
      if (it.cause) next.failureCauseMaster = it.cause.to as typeof rec.failureCauseMaster;
      if (it.effect) next.failureEffectMaster = it.effect.to as typeof rec.failureEffectMaster;
      targets.push({ rec, next });
    }

    setWsBusy(true);
    let changed = 0;
    let failed = 0;
    try {
      for (const { next } of targets) {
        const entry = loaded.find((x) => x.rec.id === next.id);
        if (!entry) continue;
        const toWrite: FmeaRecord = {
          ...next,
          updatedAt: new Date().toISOString(),
          updatedBy: user.username,
        };
        const wr = await api.fmea.write({
          record: toWrite,
          fileName: entry.file.name,
          overwrite: true,
        });
        if (!wr.ok) {
          failed++;
          continue;
        }
        patchCache(entry.file.fullPath, toWrite);
        changed++;
      }
    } catch (e) {
      showToast(`词表归并中断：${e instanceof Error ? e.message : String(e)}`);
    }
    setWsBusy(false);
    if (changed) await refresh();
    if (changed) {
      showToast(`词表归并完成：应用 ${changed} 条` + (failed ? `，${failed} 条保存失败` : ''));
    } else if (failed) {
      showToast(`词表归并失败 ${failed} 条`);
    } else {
      showToast('未应用任何归并');
    }
  };

  /**
   * 批量状态推进：逐条校验转换规则与角色权限，只推进当前状态允许且有权操作的条目，
   * 不允许的计入跳过数，最后统一提示并刷新。
   */
  const batchTransit = async (target: FmeaStatus) => {
    if (!wsSelected.length || wsBusy) return;
    setWsBusy(true);
    const actorName = user.displayName || user.username;
    const today = todayIso();
    let okCount = 0;
    let skipCount = 0;
    let blockedCount = 0;
    let signoffBlockedCount = 0;
    let deniedCount = 0;
    let wrote = false;
    try {
      for (const id of wsSelected) {
        const entry = loaded.find((x) => x.rec.id === id);
        if (!entry) {
          skipCount++;
          continue;
        }
        // 角色权限：无权流转的条目直接跳过，最后汇总提示
        if (!canChangeStatus(entry.rec, actor, target)) {
          deniedCount++;
          continue;
        }
        const current = (entry.rec.status || 'draft') as FmeaStatus;
        // 发布前校验：不合格的条目跳过，最后统一汇总提示
        let base: FmeaRecord = entry.rec;
        if (target === 'published') {
          // 两级签核未完成的条目不能发布（批量同样受约束）
          if (!isSignoffComplete(entry.rec)) {
            signoffBlockedCount++;
            continue;
          }
          const check = validateBeforePublish(entry.rec);
          if (check.errors.length) {
            blockedCount++;
            continue;
          }
          // 版本号：空或 V0.x 发布时自动升到 V1.0（V1.0 及以上保持不变）
          base = { ...base, version: promoteFmeaVersion(entry.rec.version) };
          // 复审日期为空且有 AP 时按复审矩阵（层级基础周期 × AP 覆盖，取较小值）自动推算
          if (entry.rec.apLevel && !entry.rec.reviewDueAt) {
            const due = suggestReviewDueAt(entry.rec.apLevel, entry.rec.layer, entry.rec.recordDate || today);
            if (due) base = { ...base, reviewDueAt: due };
          }
        }
        const res = tryTransitStatus(current, target, actorName, '批量操作');
        if (!res.ok) {
          skipCount++;
          continue;
        }
        const updated: FmeaRecord = {
          ...base,
          status: res.newStatus,
          statusHistory: [...(base.statusHistory || []), res.entry],
          // 审计日志：批量流转同样逐条留痕（含备注与当时版本）
          auditLog: appendAudit(
            base,
            auditEntryFromStatus(
              current,
              res.newStatus,
              actorName,
              res.entry.at,
              res.entry.note,
              recordVersion(base),
            ),
          ),
          updatedAt: new Date().toISOString(),
          updatedBy: user.username,
        };
        const wr = await api.fmea.write({
          record: updated,
          fileName: entry.file.name,
          overwrite: true,
        });
        if (!wr.ok) {
          skipCount++;
          continue;
        }
        patchCache(entry.file.fullPath, updated);
        wrote = true;
        okCount++;
      }
    } catch (e) {
      showToast(`批量操作中断：${e instanceof Error ? e.message : String(e)}`);
    }
    setWsBusy(false);
    setWsSelected([]);
    if (okCount) {
      const parts: string[] = [];
      if (skipCount) parts.push(`跳过 ${skipCount} 条（当前状态不允许）`);
      if (blockedCount) parts.push(`发布前校验未通过 ${blockedCount} 条`);
      if (signoffBlockedCount) parts.push(`未完成审核 / 批准签核 ${signoffBlockedCount} 条`);
      if (deniedCount) parts.push(`无权限 ${deniedCount} 条`);
      if (target === 'voided') parts.push('建议为作废条目登记替代条目');
      showToast(
        `已批量转为「${FMEA_STATUS_META[target].label}」${okCount} 条` +
          (parts.length ? `，${parts.join('，')}` : ''),
      );
    } else if (deniedCount && !blockedCount) {
      showToast(`当前角色无权把所选 ${deniedCount} 条转为「${FMEA_STATUS_META[target].label}」`);
    } else if (blockedCount) {
      showToast(
        `发布前校验未通过 ${blockedCount} 条：层级/条目类型/方法版本/密级/适用范围、S-O-D 评分、措施内容/责任人/计划完成日期需先补齐`,
      );
    } else {
      showToast(skipCount ? '所选条目当前状态均不允许该操作' : '请先勾选条目');
    }
    if (wrote) await refresh();
  };

  /** 引用到当前项目：写入引用记录，形成「被哪些项目引用」的可追溯链路 */
  const citeToProject = async () => {
    if (!record || !selected) return;
    const project = projects.find((p) => p.id === citeProjectId);
    if (!project) {
      showToast('请先在「项目管理」中创建项目');
      return;
    }
    setSaving(true);
    try {
      const next = withAudit(
        addFmeaCitation(record, {
          projectId: project.id,
          projectName: project.name,
          username: user.username,
          displayName: user.displayName,
          at: new Date().toISOString(),
          note: citeNote.trim(),
          // 引用留痕带版本：记录被引用条目此刻的版本号
          version: recordVersion(record),
        }),
        // 审计日志：引用到项目同样留痕（项目名 + 引用说明）
        newAuditEntry({
          by: operatorName,
          action: '引用',
          version: recordVersion(record),
          note:
            `引用到项目「${project.name}」` + (citeNote.trim() ? `：${citeNote.trim()}` : ''),
        }),
      );
      const res = await api.fmea.write({
        record: next,
        fileName: selected.file.name,
        overwrite: true,
      });
      if (!res.ok) {
        setError(`记录引用失败：${res.message || '未知错误'}`);
        return;
      }
      patchCache(selected.file.fullPath, next);
      setCiteNote('');
      showToast(`已成功引用到「${project.name}」`);
    } finally {
      setSaving(false);
    }
  };

  const copyCard = async () => {
    if (!record) return;
    try {
      await navigator.clipboard.writeText(fmeaCardText(record));
      showToast('卡片内容已复制，可直接粘贴到设计说明或邮件');
    } catch {
      showToast('复制失败，请检查剪贴板权限');
    }
  };

  const downloadCsv = async () => {
    if (!record) return;
    if (!canExport(record, actor)) {
      showToast('当前密级不允许导出');
      return;
    }
    const res = await api.file.save({
      defaultName: fmeaCsvFileName(record),
      content: fmeaRecordToCsv(record, reuseCounts[record.id] || 0),
    });
    if (!res.ok) {
      if (!res.canceled) showToast('保存 CSV 失败');
      return;
    }
    // 审计日志：单条导出写回该记录（失败不影响已完成的导出）
    try {
      if (selected) {
        const next = withAudit(
          record,
          newAuditEntry({
            by: operatorName,
            action: '导出',
            version: recordVersion(record),
            note: '单条 CSV 导出',
          }),
        );
        const wr = await api.fmea.write({ record: next, fileName: selected.file.name, overwrite: true });
        if (wr.ok) patchCache(selected.file.fullPath, next);
      }
      showToast('CSV 已保存，审计已记录');
    } catch {
      showToast('CSV 已保存（审计写回失败）');
    }
  };

  /**
   * 审核 / 批准两级签核（《FMEA 库建立策略》9.4）：
   * 「审核」只落签核并留在评审中；「批准」在发布前校验通过后写入签核并自动发布。
   */
  const doSignoff = async (level: FmeaSignoffLevel) => {
    if (!record || !selected || saving) return;
    const st = signoffState(record);
    if (st.pending !== level) {
      showToast(st.pending ? `当前待办是「${st.pending}」，请按顺序签核` : '当前无需签核');
      return;
    }
    const perm = canSignoff(record, actor, level, st.review?.by);
    if (!perm.ok) {
      showToast(perm.reason);
      return;
    }
    // 批准会同时发布，先做发布前校验（缺项直接拦下，不写签核）
    let publishBase: FmeaRecord = record;
    if (level === '批准') {
      const check = validateBeforePublish(record);
      if (check.errors.length) {
        setError(`发布前校验未通过：${check.errors.join('；')}`);
        showToast(`发布前校验未通过（${check.errors.length} 项），已阻止发布`);
        return;
      }
      publishBase = { ...record, version: promoteFmeaVersion(record.version) };
      if (record.apLevel && !record.reviewDueAt) {
        const due = suggestReviewDueAt(record.apLevel, record.layer, record.recordDate || today);
        if (due) publishBase = { ...publishBase, reviewDueAt: due };
      }
    }
    const now = new Date().toISOString();
    const signoff = newFmeaSignoff({
      id: record.id,
      version: publishBase.version,
      level,
      username: user.username,
      displayName: operatorName,
      at: now,
      opinion: signoffOpinion,
    });
    const note = `${level}${user.role === 'admin' ? '（管理员代签）' : ''}${signoff.opinion ? `：${signoff.opinion}` : ''}`;
    let updated: FmeaRecord = {
      ...publishBase,
      signoffs: [...(record.signoffs || []), signoff],
      // 签核结果同步到「审核 / 批准」字段，兼容既有导出与筛选
      ...(level === '审核'
        ? { reviewedBy: operatorName }
        : { approvedBy: operatorName, approvedAt: today }),
      updatedAt: now,
      updatedBy: user.username,
    };
    if (level === '批准') {
      const res = tryTransitStatus('review', 'published', operatorName, note, now);
      if (!res.ok) {
        showToast(`状态转换失败：${res.reason}`);
        return;
      }
      updated = {
        ...updated,
        status: res.newStatus,
        statusHistory: [...(record.statusHistory || []), res.entry],
        auditLog: appendAudit(
          updated,
          auditEntryFromStatus('review', 'published', operatorName, now, note, recordVersion(updated)),
        ),
      };
    } else {
      updated = {
        ...updated,
        auditLog: appendAudit(
          updated,
          newAuditEntry({ by: operatorName, action: '评审通过', version: recordVersion(updated), note }),
        ),
      };
    }
    setSaving(true);
    try {
      const wr = await api.fmea.write({ record: updated, fileName: selected.file.name, overwrite: true });
      if (!wr.ok) {
        showToast(`保存失败：${wr.message || ''}`);
        return;
      }
      patchCache(selected.file.fullPath, updated);
      setSignoffOpinion('');
      showToast(level === '审核' ? '已审核通过，待批准人批准' : '已批准并发布');
      if (level === '批准') void notifyChangeSubscribers(updated, record.version, '发布');
      await refresh();
    } catch (e) {
      showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  /** 证据附件：选择本地文件 → 复制进库内 _attachments → 写回记录索引 */
  const addAttachments = async () => {
    if (!record || !selected || saving) return;
    if (!canEdit(record, actor)) {
      showToast('当前角色无权为该条目留存证据附件');
      return;
    }
    setSaving(true);
    try {
      const res = await api.fmea.attachPick({ fileName: selected.file.name, addedBy: user.username });
      if (!res.ok) {
        if (!res.canceled) showToast(res.message || '附件留存失败');
        return;
      }
      const added = res.attachments || [];
      if (!added.length) return;
      const now = new Date().toISOString();
      const before = (record.attachments || []).length;
      const updated: FmeaRecord = {
        ...record,
        attachments: [...(record.attachments || []), ...added],
        updatedAt: now,
        updatedBy: user.username,
        auditLog: appendAudit(
          record,
          newAuditEntry({
            by: operatorName,
            action: '修改',
            version: recordVersion(record),
            field: 'attachments',
            fieldLabel: '证据附件',
            before: `${before} 个`,
            after: `${before + added.length} 个`,
            note: `留存附件：${added.map((a) => a.name).join('；')}`,
          }),
        ),
      };
      const wr = await api.fmea.write({ record: updated, fileName: selected.file.name, overwrite: true });
      if (!wr.ok) {
        showToast(`附件留存失败：${wr.message || ''}`);
        return;
      }
      patchCache(selected.file.fullPath, updated);
      showToast(`已留存 ${added.length} 个证据附件`);
      await refresh();
    } catch (e) {
      showToast(`附件留存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  /** 打开附件（系统默认程序），文件本体常驻库内 */
  const openAttachment = async (att: FmeaAttachment) => {
    const res = await api.fmea.attachOpen({ path: att.path });
    if (!res.ok) showToast(res.message || '附件打开失败');
  };

  /** 从条目移除附件索引（文件本体保留在 _attachments，保证证据可追溯） */
  const detachAttachment = async (att: FmeaAttachment) => {
    if (!record || !selected || saving) return;
    if (!canEdit(record, actor)) {
      showToast('当前角色无权移除证据附件');
      return;
    }
    if (
      !window.confirm(
        `从条目移除附件「${att.name}」？\n仅移除索引，文件本体仍保留在库内 _attachments 目录，可追溯。`,
      )
    ) {
      return;
    }
    const now = new Date().toISOString();
    const rest = (record.attachments || []).filter((a) => a.path !== att.path);
    const updated: FmeaRecord = {
      ...record,
      attachments: rest,
      updatedAt: now,
      updatedBy: user.username,
      auditLog: appendAudit(
        record,
        newAuditEntry({
          by: operatorName,
          action: '修改',
          version: recordVersion(record),
          field: 'attachments',
          fieldLabel: '证据附件',
          before: `${(record.attachments || []).length} 个`,
          after: `${rest.length} 个`,
          note: `移除附件：${att.name}（文件保留在库内）`,
        }),
      ),
    };
    setSaving(true);
    try {
      const wr = await api.fmea.write({ record: updated, fileName: selected.file.name, overwrite: true });
      if (!wr.ok) {
        showToast(`移除失败：${wr.message || ''}`);
        return;
      }
      patchCache(selected.file.fullPath, updated);
      showToast('已从条目移除附件（文件保留）');
      await refresh();
    } catch (e) {
      showToast(`移除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const removeRecord = async (file: FmeaFile) => {
    const rec = cache[file.fullPath];
    if (rec && !canDelete(rec, actor)) {
      showToast('当前角色无权删除该条目（需库管理员，或家族负责人处理基础层 / 家族层）');
      return;
    }
    const reason = window.prompt(
      `将「${file.name}」移入回收站？\n\n条目文件不会物理删除，库管理员确认前可随时恢复；历史版本与附件一并保留。\n请填写删除原因（必填）：`,
      '',
    );
    if (reason === null) return;
    if (!reason.trim()) {
      showToast('请填写删除原因');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.fmea.recycleDelete({
        fullPath: file.fullPath,
        id: rec?.id,
        title: rec?.title || rec?.failureMode,
        version: rec?.version,
        reason: reason.trim(),
        by: user.username,
      });
      if (!res.ok) {
        setError(`移入回收站失败：${res.message || '未知错误'}`);
        return;
      }
      if (selectedPath === file.fullPath) {
        setSelectedPath(null);
        setEditDraft(null);
        clearUnsaved();
      }
      setCache((prev) => {
        const next = { ...prev };
        delete next[file.fullPath];
        return next;
      });
      showToast('已移入回收站（删除原因与操作人已留痕）');
      void reloadRecycle();
      await refresh();
    } catch (e) {
      setError(`移入回收站失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  /** 回收站清单（待确认 / 已恢复 / 已销毁，新的在前） */
  const reloadRecycle = useCallback(async () => {
    try {
      const res = await api.fmea.recycleList();
      setRecycleEntries(res.ok ? res.entries || [] : []);
    } catch {
      // 回收站读取失败不影响检索主流程
    }
  }, []);

  /** 首屏预热回收站数量，便于在工具条上提示待确认条数 */
  useEffect(() => {
    void reloadRecycle();
  }, [reloadRecycle]);

  /** 待确认（可恢复 / 可销毁）的回收站条数 */
  const recyclePending = useMemo(
    () => recycleEntries.filter((e) => e.status === '待确认').length,
    [recycleEntries],
  );

  /** 从回收站恢复 */
  const restoreRecycle = async (entry: FmeaRecycleEntry) => {
    setRecycleBusy(entry.stamp);
    try {
      const res = await api.fmea.recycleRestore({ stamp: entry.stamp, by: user.username });
      showToast(res.ok ? `已恢复 ${entry.originalName}` : res.message || '恢复失败');
      if (res.ok) {
        await reloadRecycle();
        await refresh();
      }
    } finally {
      setRecycleBusy('');
    }
  };

  /** 彻底销毁（仅库管理员，二次确认） */
  const purgeRecycle = async (entry: FmeaRecycleEntry) => {
    if (!canPurge(actor)) {
      showToast('仅库管理员可彻底销毁回收站条目');
      return;
    }
    if (
      !window.confirm(
        `彻底销毁「${entry.originalName}」？\n\n文件与历史版本将被删除，此操作不可恢复（销毁记录会留在回收站索引中）。`,
      )
    ) {
      return;
    }
    setRecycleBusy(entry.stamp);
    try {
      const res = await api.fmea.recyclePurge({ stamp: entry.stamp, by: user.username });
      showToast(res.ok ? '已彻底销毁' : res.message || '销毁失败');
      if (res.ok) await reloadRecycle();
    } finally {
      setRecycleBusy('');
    }
  };

  const startEdit = () => {
    if (!record) return;
    if (!canEdit(record, actor)) {
      showToast('当前角色或记录状态不允许编辑');
      return;
    }
    setEditDraft(draftFromRecord(record));
    setEditIssues([]);
  };

  /**
   * 打开「从此条目派生」对话框（《FMEA 库建立策略》6.4）：家族层 / 模板骨架复制到项目层或案例层。
   * 从模板新建时目标层默认案例层、关系默认「引用」。
   */
  const openReuseDialog = (
    source: FmeaRecord,
    relationType = '改编',
    layer: FmeaLayer = '项目层',
  ) => {
    if (!canCreate(actor)) {
      showToast('当前角色没有新建条目的权限');
      return;
    }
    if (!canReuseSource(source, actor)) {
      showToast('该条目不能作为复用来源（需家族层 / 基础层 / 模板）');
      return;
    }
    // 目标密级默认「内部」；操作者密级低于内部时降到自身密级
    const base: FmeaConfidentiality = canSetConfidentiality('内部', actor) ? '内部' : resolveClearance(actor);
    setReuseDialog({
      source,
      layer,
      entryType: source.entryType,
      relationType,
      linkedProject: source.linkedProject,
      confidentiality: base,
      note: '',
      error: '',
    });
  };

  /** 确认派生：生成 V3 编号 → 生成派生草稿 → 入库（不覆盖同名文件），成功后选中新条目 */
  const confirmReuse = async () => {
    const dlg = reuseDialog;
    if (!dlg || reusing) return;
    if (!canCreate(actor)) {
      setReuseDialog({ ...dlg, error: '当前角色没有新建条目的权限' });
      return;
    }
    if (!canSetConfidentiality(dlg.confidentiality, actor)) {
      setReuseDialog({
        ...dlg,
        error: `密级「${dlg.confidentiality}」高于您的权限范围（当前密级：${resolveClearance(actor)}）`,
      });
      return;
    }
    setReusing(true);
    try {
      // V3 编号：按「目标层 + 目标类型 + 族码」递增，族码沿用来源条目的产品大类
      const familyCode = familyCodeOfDraft(dlg.source);
      const id = nextFmeaIdV3(files.map((f) => f.name), dlg.layer, dlg.entryType, familyCode);
      const derived = buildReusedDraft(
        dlg.source,
        actor,
        {
          layer: dlg.layer,
          entryType: dlg.entryType,
          relationType: dlg.relationType,
          note: dlg.note,
          linkedProject: dlg.linkedProject,
          confidentiality: dlg.confidentiality,
        },
        id,
      );
      const res = await api.fmea.write({
        record: derived,
        fileName: fmeaFileName(id),
        overwrite: false,
      });
      if (!res.ok) {
        setReuseDialog({
          ...dlg,
          error: res.exists
            ? `编号 ${id} 已有同名条目，请刷新后重试`
            : `保存失败：${res.message || '未知错误'}`,
        });
        return;
      }
      setReuseDialog(null);
      showToast(`已生成 ${id}（${dlg.layer} · ${dlg.relationType}自 ${dlg.source.id}），已选中新条目`);
      await refresh();
      if (res.filePath) setPendingSelect(res.filePath);
    } catch (e) {
      setReuseDialog({ ...dlg, error: `保存失败：${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setReusing(false);
    }
  };

  const saveEdit = async (): Promise<boolean> => {
    if (!editDraft) return true;
    if (!record || !selected) return false;
    // 密级只能设到不高于自身 clearance 的等级（《FMEA 库建立策略》第 9 章）
    if (!canSetConfidentiality(editDraft.confidentiality, actor)) {
      setEditIssues(['密级高于您的权限范围，请降低密级后再保存']);
      showToast('密级高于您的权限范围');
      return false;
    }
    const v = validateFmeaDraft(editDraft);
    if (v.errors.length) {
      setEditIssues(v.errors.map((i) => i.message));
      return false;
    }
    // 已发布条目的实质修改必须走变更单：先开对话框，确认后在 confirmChangeDialog 里落盘
    // （此时返回 false 表示「尚未写入」，关闭窗口前会继续拦截，不会丢修改）
    if (requiresChangeOrder(record.status || 'draft')) {
      openChangeDialog('edit', editDraft);
      return false;
    }
    setSaving(true);
    try {
      const upgraded = buildFmeaRecordSafe(editDraft, record, user);
      // 审计日志：逐字段「修改」+ 一条「升版」汇总
      const next = withAudit(upgraded, editAuditEntries(record, editDraft, upgraded));
      const res = await api.fmea.write({
        record: next,
        fileName: selected.file.name,
        overwrite: true,
      });
      if (!res.ok) {
        setError(`保存失败：${res.message || '未知错误'}`);
        return false;
      }
      patchCache(selected.file.fullPath, next);
      setEditDraft(null);
      setEditIssues([]);
      clearUnsaved();
      showToast(`已保存修改（${next.version}，第 ${next.revision} 次修订）`);
      // 修订生效：通知引用过该条目的项目使用人（《FMEA 库建立策略》7.3）
      void notifyChangeSubscribers(next, record.version, '修订');
      await refresh();
      return true;
    } finally {
      setSaving(false);
    }
  };

  // 编辑期间把保存动作注册给退出守卫；字段变化时刷新闭包，保证保存的是最新草稿
  useEffect(() => {
    if (!editDraft) return;
    registerSaveHandler(saveEdit);
    return () => registerSaveHandler(null);
  }, [editDraft]);

  /**
   * 变更单统一落盘：写回记录 parquet（覆盖保存），刷新缓存与库列表。
   * 注意：旧版本文件暂不单独归档，修改前的原值留在变更单 fieldDiffs 中（后续审计项）。
   */
  const persistRecord = async (next: FmeaRecord): Promise<boolean> => {
    if (!selected) return false;
    setSaving(true);
    try {
      const res = await api.fmea.write({
        record: next,
        fileName: selected.file.name,
        overwrite: true,
      });
      if (!res.ok) {
        showToast(`保存失败：${res.message || '未知错误'}`);
        return false;
      }
      patchCache(selected.file.fullPath, next);
      // 变更单生效导致版本变化时，通知引用方
      if (record && next.version !== record.version) {
        void notifyChangeSubscribers(next, record.version, '变更生效');
      }
      await refresh();
      return true;
    } catch (e) {
      showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** 打开变更单对话框（手工发起 / 已发布条目强制变更单 / 作废说明） */
  const openChangeDialog = (mode: ChangeDialogState['mode'], draft?: FmeaDraft) => {
    if (!record) return;
    setChangeDialog({
      mode,
      type: mode === 'void' ? '作废' : '升版',
      summary: '',
      impact: '',
      // 批准人 / 库管理员默认「同时批准生效」，其他角色只能停在审批中
      autoApprove: canDecideChange(null, actor),
      diffs: mode === 'edit' && draft ? diffFmeaDraft(record, draft) : [],
      draft,
      error: '',
    });
  };

  /** 确认变更单：按模式分别处理（编辑升版 / 作废 / 手工登记） */
  const confirmChangeDialog = async () => {
    if (!changeDialog || !record || !selected) return;
    const summary = changeDialog.summary.trim();
    const impact = changeDialog.impact.trim();
    const type = changeDialog.mode === 'void' ? '作废' : changeDialog.type;
    if (!summary) {
      setChangeDialog({ ...changeDialog, error: '请填写变更说明（必填）' });
      return;
    }
    if (!impact) {
      setChangeDialog({ ...changeDialog, error: '请填写影响范围（必填）' });
      return;
    }

    // 1) 编辑并升版保存：先算升版后的记录，再追加变更单（已生效 / 审批中）
    if (changeDialog.mode === 'edit') {
      const draft = changeDialog.draft;
      if (!draft) return;
      const next = buildFmeaRecordSafe(draft, record, user);
      let change = createChange(
        record,
        actor,
        { type, summary, impact, fieldDiffs: diffFmeaDraft(record, draft) },
        next.version,
      );
      if (changeDialog.autoApprove && canDecideChange(change, actor)) {
        const approved = approveChange(change, actor);
        const effected = approved.ok ? effectChange(approved.change, actor) : approved;
        change = effected.ok ? effected.change : approved.ok ? approved.change : change;
      } else {
        const submitted = submitChange(change, actor);
        if (submitted.ok) change = submitted.change;
      }
      // 审计日志：逐字段「修改」+「升版」汇总 + 变更单各环节
      const auditEntries: FmeaAuditEntry[] = [
        ...editAuditEntries(record, draft, next),
        ...changeAuditEntries(change),
      ];
      const saved: FmeaRecord = withAudit(
        { ...next, changes: [...(next.changes || []), change] },
        auditEntries,
      );
      if (!(await persistRecord(saved))) return;
      setChangeDialog(null);
      setEditDraft(null);
      setEditIssues([]);
      clearUnsaved();
      showToast(
        `已保存修改（${saved.version}），变更单 ${change.changeNo} ${change.status}` +
          (change.status === '审批中' ? '（等待批准）' : ''),
      );
      return;
    }

    // 2) 作废：变更说明与状态流转一起落盘；无批准权限时变更单停在审批中
    if (changeDialog.mode === 'void') {
      if (!canChangeStatus(record, actor, 'voided')) {
        setChangeDialog({ ...changeDialog, error: '当前角色无权作废该条目' });
        return;
      }
      const res = tryTransitStatus(
        (record.status || 'draft') as FmeaStatus,
        'voided',
        user.displayName || user.username,
        summary,
      );
      if (!res.ok) {
        setChangeDialog({ ...changeDialog, error: `状态转换失败：${res.reason}` });
        return;
      }
      let change = createChange(record, actor, { type, summary, impact }, recordVersion(record));
      if (canDecideChange(change, actor)) {
        const approved = approveChange(change, actor);
        const effected = approved.ok ? effectChange(approved.change, actor) : approved;
        change = effected.ok ? effected.change : approved.ok ? approved.change : change;
      } else {
        const submitted = submitChange(change, actor);
        if (submitted.ok) change = submitted.change;
      }
      const saved: FmeaRecord = withAudit(
        {
          ...record,
          status: res.newStatus,
          statusHistory: [...(record.statusHistory || []), res.entry],
          changes: [...(record.changes || []), change],
          updatedAt: new Date().toISOString(),
          updatedBy: user.username,
        },
        [
          // 审计日志：作废流转 + 变更单各环节
          auditEntryFromStatus(
            (record.status || 'draft') as FmeaStatus,
            res.newStatus,
            operatorName,
            res.entry.at,
            res.entry.note,
            recordVersion(record),
          ),
          ...changeAuditEntries(change),
        ],
      );
      if (!(await persistRecord(saved))) return;
      setChangeDialog(null);
      showToast(
        `已作废，变更单 ${change.changeNo} ${change.status}` +
          (change.status === '审批中' ? '（您的角色无批准权限，需由批准人审批）' : ''),
      );
      return;
    }

    // 3) 手工发起：只登记草稿变更单，不改变记录内容
    const change = createChange(record, actor, { type, summary, impact }, recordVersion(record));
    const saved: FmeaRecord = withAudit(
      {
        ...record,
        changes: [...(record.changes || []), change],
        updatedAt: new Date().toISOString(),
        updatedBy: user.username,
      },
      // 审计日志：登记变更申请
      changeAuditEntries(change),
    );
    if (!(await persistRecord(saved))) return;
    setChangeDialog(null);
    showToast(`已登记变更单草稿 ${change.changeNo}`);
  };

  /** 变更单流转：提交审批 / 批准 / 驳回 / 生效（成功后写回记录） */
  const runChangeAction = async (
    index: number,
    kind: 'submit' | 'approve' | 'reject' | 'effect',
    reason = '',
  ) => {
    if (!record) return;
    const target = (record.changes || [])[index];
    if (!target) return;
    const res =
      kind === 'submit'
        ? submitChange(target, actor)
        : kind === 'approve'
          ? approveChange(target, actor)
          : kind === 'reject'
            ? rejectChange(target, actor, reason)
            : effectChange(target, actor);
    if (!res.ok) {
      showToast(res.reason);
      return;
    }
    // 审计日志：提交审批 / 批准 → 变更审批；驳回 → 变更驳回；生效 → 变更生效（备注带变更单号）
    const action =
      kind === 'reject' ? '变更驳回' : kind === 'effect' ? '变更生效' : '变更审批';
    const note =
      kind === 'submit'
        ? `变更单 ${res.change.changeNo} 提交审批`
        : kind === 'approve'
          ? `变更单 ${res.change.changeNo} 批准`
          : kind === 'reject'
            ? `变更单 ${res.change.changeNo} 驳回${reason ? `：${reason.trim()}` : ''}`
            : `变更单 ${res.change.changeNo} 生效`;
    const saved: FmeaRecord = withAudit(
      {
        ...record,
        changes: (record.changes || []).map((c, i) => (i === index ? res.change : c)),
        updatedAt: new Date().toISOString(),
        updatedBy: user.username,
      },
      newAuditEntry({ by: operatorName, action, note }),
    );
    if (!(await persistRecord(saved))) return;
    setRejectDraft(null);
    showToast(`变更单 ${res.change.changeNo} 已转为「${res.change.status}」`);
  };

  // 离开页面时注销保存回调并清除未保存标记，避免退出确认误判
  useEffect(
    () => () => {
      registerSaveHandler(null);
      clearUnsaved();
    },
    [],
  );

  const resetFilters = () => {
    setKeyword('');
    setSystemFilter('all');
    setProductFilter('all');
    setCategoryFilter('all');
    setRiskFilter('all');
    setApFilter('all');
    setStatusFilter('all');
    setYearFilter('all');
    setLayerFilter('all');
    setEntryTypeFilter('all');
    setMethodVersionFilter('all');
    setConfidentialityFilter('all');
    setDueReviewOnly(false);
    setDueSoonOnly(false);
    setOverdueActionOnly(false);
    setPendingChangeOnly(false);
  };
  const hasFilter =
    !!query ||
    systemFilter !== 'all' ||
    productFilter !== 'all' ||
    categoryFilter !== 'all' ||
    riskFilter !== 'all' ||
    apFilter !== 'all' ||
    statusFilter !== 'all' ||
    yearFilter !== 'all' ||
    layerFilter !== 'all' ||
    entryTypeFilter !== 'all' ||
    methodVersionFilter !== 'all' ||
    confidentialityFilter !== 'all' ||
    dueReviewOnly ||
    dueSoonOnly ||
    overdueActionOnly ||
    pendingChangeOnly;

  return (
    <div className={`test-search fmea-page view-${view}`}>
      <div className="settings-card">
        <div className="ts-head">
          <h3>FMEA库</h3>
          <div className="ts-status">
            <span>
              服务器状态：
              {reachable === null ? (
                '检测中…'
              ) : reachable ? (
                <b className="ok">可达</b>
              ) : (
                <b className="warn">
                  {'不可达，请检查网络或 UNC 路径'}
                </b>
              )}
            </span>
            <span className="chip">案例 {loaded.length}</span>
            <span className="chip" title="家族层条目数（新项目按族复用骨架）">
              家族层 {familyLayerCount}
            </span>
            <span className="chip" title="模板类条目数（新建条目可套用）">
              模板 {templateCount}
            </span>
            <span className="chip" title="库内条目被其他条目复用的总次数（复用率统计口径）">
              被复用 {reusedTotal}
            </span>
            {cacheBusy && <span className="chip">读取中…</span>}
            <button className="btn-ghost sm" onClick={refresh} disabled={busy}>
              {busy ? '刷新中…' : '刷新'}
            </button>
            {!IS_STANDARD && canCreate(actor) && (
              <button
                className="btn-ghost sm"
                onClick={() => setTemplatePicker({ keyword: '' })}
                title="从基础层 / 模板条目派生新条目"
              >
                从模板新建
              </button>
            )}
            {!IS_STANDARD && onOpenImport && (
              <button className="btn-primary sm" onClick={onOpenImport}>
                导入新案例
              </button>
            )}
          </div>
        </div>
        <div className="ts-toolbar">
          <input
            className="search-input"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索失效模式 / 部件 / 材料 / 措施，支持同义词：漏油→泄漏、裂纹→开裂"
          />
          <select className="tu-project" value={systemFilter} onChange={(e) => setSystemFilter(e.target.value)}>
            <option value="all">全部系统（{loaded.length}）</option>
            {systems.map(([m, n]) => (
              <option key={m} value={m}>
                {m}（{n}）
              </option>
            ))}
          </select>
          <select className="tu-project" value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
            <option value="all">全部产品</option>
            {products.map(([p, n]) => (
              <option key={p} value={p}>
                {p}（{n}）
              </option>
            ))}
          </select>
          <select className="tu-project" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
            <option value="all">全部失效分类</option>
            {categories.map(([c, n]) => (
              <option key={c} value={c}>
                {c}（{n}）
              </option>
            ))}
          </select>
          <select className="tu-project" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)}>
            <option value="all">全部年份</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                {y} 年
              </option>
            ))}
          </select>
          <select className="tu-project" value={sortBy} onChange={(e) => setSortBy(e.target.value as SortBy)}>
            <option value="relevance">按相关度</option>
            <option value="risk">按风险等级</option>
            <option value="latest">按最新</option>
            <option value="cited">按被引用</option>
          </select>
          {/* 树视图 / 工作表视图切换 */}
          <div className="fmea-view-switch">
            <button
              type="button"
              className={view === 'tree' ? 'active' : ''}
              onClick={() => setView('tree')}
              title="左侧树 + 右侧详情"
            >
              树
            </button>
            <button
              type="button"
              className={view === 'worksheet' ? 'active' : ''}
              onClick={() => setView('worksheet')}
              title="项目 FMEA 工作表"
            >
              工作表
            </button>
          </div>
          {view === 'worksheet' && (
            <button
              type="button"
              className="btn-link"
              onClick={() => void exportAllCsv()}
            >
              导出全部（{filtered.length}）
            </button>
          )}
          <button
            type="button"
            className={showKpi ? 'btn-link active' : 'btn-link'}
            onClick={() => setShowKpi((v) => !v)}
            title="KPI 看板：按当前筛选统计库指标与数据质量问题"
          >
            KPI 看板
          </button>
          <button
            type="button"
            className={showTodos ? 'btn-link active' : 'btn-link'}
            onClick={() => setShowTodos((v) => !v)}
            title="我的待办：复审到期 / 措施逾期 / 待我签核（逾期超 30 天标为已升级）"
          >
            我的待办（{todoSummary.total}
            {todoSummary.escalated > 0 ? ` · 升级 ${todoSummary.escalated}` : ''}
            {noticeUnread > 0 ? ` · 通知 ${noticeUnread}` : ''}）
          </button>
          {!IS_STANDARD && (
            <button
              type="button"
              className={showRecycle ? 'btn-link active' : 'btn-link'}
              onClick={() => {
                setShowRecycle((v) => !v);
                void reloadRecycle();
              }}
              title="回收站：删除的条目保留可恢复，需库管理员确认后才彻底销毁"
            >
              回收站（{recyclePending}）
            </button>
          )}
          <button
            type="button"
            className={showExportLog ? 'btn-link active' : 'btn-link'}
            onClick={() => {
              setShowExportLog((v) => !v);
              void reloadExportLogs();
            }}
            title="导出登记与复核：每次导出都留痕，秘密 / 机密及大批量导出需库管理员复核"
          >
            导出登记（{exportPending > 0 ? `待复核 ${exportPending}` : exportLogs.length}）
          </button>
          {hasFilter && (
            <button className="btn-link" onClick={resetFilters}>
              重置筛选
            </button>
          )}
          <span className="lib-count">筛选结果 {filtered.length} 条</span>
        </div>
        <div className="fmea-risk-filter">
          <span className="fmea-risk-label">风险：</span>
          {[
            ['all', `全部（${loaded.length}）`],
            ...riskCounts.map(([r, n]) => [r, `${r}风险（${n}）`] as [string, string]),
          ].map(([value, label]) => (
            <button
              key={value}
              className={riskFilter === value ? 'fmea-risk-chip active' : 'fmea-risk-chip'}
              onClick={() => setRiskFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="fmea-ap-filter">
          <span className="fmea-ap-label">AP 优先级：</span>
          {[
            { key: 'all', label: `全部（${loaded.length}）`, hint: '' },
            ...apCounts.map(([k, n]) => ({
              key: k,
              label: `${k === '未评分' ? '未评分' : k}（${n}）`,
              hint: k === '未评分' ? '缺失 S/O/D 评分，无法自动算 AP' : AP_META[k as ApLevel]?.hint || '',
            })),
          ].map((opt) => (
            <button
              key={opt.key}
              className={apFilter === opt.key ? 'fmea-ap-chip active' : 'fmea-ap-chip'}
              onClick={() => setApFilter(opt.key as ApLevel | '未评分' | 'all')}
              title={opt.hint || undefined}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="fmea-status-filter">
          <span className="fmea-status-filter-label">状态：</span>
          <button
            className={`fmea-status-chip fmea-status-all ${statusFilter === 'all' ? 'active' : ''}`}
            onClick={() => setStatusFilter('all')}
            title="不限状态"
          >
            全部（{loaded.length}）
          </button>
          {statusCounts.map(([s, n]) => (
            <button
              key={s}
              className={`fmea-status-chip fmea-status-${s} ${statusFilter === s ? 'active' : ''}`}
              onClick={() => setStatusFilter(s)}
              title={FMEA_STATUS_META[s].hint}
            >
              {FMEA_STATUS_META[s].label}（{n}）
            </button>
          ))}
        </div>
        {/* P0：库分层 / 条目类型 / 方法版本 / 密级 + 复审到期 / 措施逾期 */}
        <div className="fmea-lib-filter">
          <span className="fmea-risk-label">库属性：</span>
          <select className="tu-project" value={layerFilter} onChange={(e) => setLayerFilter(e.target.value)}>
            <option value="all">全部层级（{loaded.length}）</option>
            {layers.map(([v, n]) => (
              <option key={v} value={v}>
                {v}（{n}）
              </option>
            ))}
          </select>
          <select className="tu-project" value={entryTypeFilter} onChange={(e) => setEntryTypeFilter(e.target.value)}>
            <option value="all">全部条目类型</option>
            {entryTypes.map(([v, n]) => (
              <option key={v} value={v}>
                {v}（{n}）
              </option>
            ))}
          </select>
          <select
            className="tu-project"
            value={methodVersionFilter}
            onChange={(e) => setMethodVersionFilter(e.target.value)}
          >
            <option value="all">全部方法版本</option>
            {methodVersions.map(([v, n]) => (
              <option key={v} value={v}>
                {v}（{n}）
              </option>
            ))}
          </select>
          <select
            className="tu-project"
            value={confidentialityFilter}
            onChange={(e) => setConfidentialityFilter(e.target.value)}
          >
            <option value="all">全部密级</option>
            {confidentialities.map(([v, n]) => (
              <option key={v} value={v}>
                {v}（{n}）
              </option>
            ))}
          </select>
          <button
            type="button"
            className={dueReviewOnly ? 'fmea-risk-chip active fmea-due-chip' : 'fmea-risk-chip fmea-due-chip'}
            onClick={() => setDueReviewOnly((v) => !v)}
            title="只看已到下次复审日期的条目（作废/归档不计）"
          >
            复审到期（{dueReviewCount}）
          </button>
          <button
            type="button"
            className={dueSoonOnly ? 'fmea-risk-chip active fmea-due-chip' : 'fmea-risk-chip fmea-due-chip'}
            onClick={() => setDueSoonOnly((v) => !v)}
            title={`只看 ${REVIEW_ALERT_DAYS} 天内即将到期、但尚未到期的条目（作废/归档不计）`}
          >
            {REVIEW_ALERT_DAYS} 天内到期（{dueSoonCount}）
          </button>
          <button
            type="button"
            className={
              overdueActionOnly ? 'fmea-risk-chip active fmea-overdue-chip' : 'fmea-risk-chip fmea-overdue-chip'
            }
            onClick={() => setOverdueActionOnly((v) => !v)}
            title="只看计划完成日期已过、但措施未完成/未关闭的条目"
          >
            措施逾期（{overdueActionCount}）
          </button>
          <button
            type="button"
            className={
              pendingChangeOnly ? 'fmea-risk-chip active fmea-change-chip' : 'fmea-risk-chip fmea-change-chip'
            }
            onClick={() => setPendingChangeOnly((v) => !v)}
            title="只看有变更单处于「审批中」的条目（已发布条目的修改待批准）"
          >
            变更待批（{pendingChangeTotal}）
          </button>
        </div>
        {/* 复审到期提醒条：按复审矩阵（层级基础周期 × AP 覆盖）算出的下次复审日期 */}
        {reviewAlerts.total > 0 && (
          <div className="fmea-review-alert">
            <span className="fra-title">复审提醒</span>
            <span className="fra-text">
              已到期 <b className="fra-num warn">{reviewAlerts.due.length}</b> 条
              {reviewAlerts.due[0]
                ? `（${reviewAlerts.due[0].id} 已逾期 ${Math.abs(reviewAlerts.due[0].daysLeft)} 天）`
                : ''}
              ，{reviewAlerts.warnDays} 天内到期 <b className="fra-num">{reviewAlerts.soon.length}</b> 条
            </span>
            {reviewAlerts.due.length > 0 && (
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setDueReviewOnly(true);
                  setDueSoonOnly(false);
                }}
              >
                只看已到期
              </button>
            )}
            {reviewAlerts.soon.length > 0 && (
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  setDueSoonOnly(true);
                  setDueReviewOnly(false);
                }}
              >
                只看即将到期
              </button>
            )}
          </div>
        )}
        {hiddenByScope > 0 && (
          <div
            className="fmea-clearance-hint"
            title="项目 / 产线范围在「设置 → FMEA 权限」里维护；未填关联项目的通用条目不按范围隔离"
          >
            另有 {hiddenByScope} 条不在您的项目范围（{fmeaScopeSummary(actor)}）内未显示
          </div>
        )}
        {hiddenByClearance > 0 && (
          <div
            className="fmea-clearance-hint"
            title={`当前身份：${FMEA_ROLE_META[resolveFmeaRole(actor)].label} · 密级 ${resolveClearance(actor)}`}
          >
            另有 {hiddenByClearance} 条超出您的密级范围未显示（当前密级：{resolveClearance(actor)}）
          </div>
        )}
      </div>

      {/* 回收站：删除的条目保留原文件，库管理员确认后才彻底销毁 */}
      {!IS_STANDARD && showRecycle && (
        <div className="fmea-recycle-panel">
          <div className="frp-head">
            <b>回收站（待确认 {recyclePending} / 共 {recycleEntries.length}）</b>
            <span className="frp-sub">
              条目文件保留在库内 _recycle 目录，历史版本与附件一并保留；恢复后按原编号回到库中
            </span>
            <div className="frp-actions">
              <button type="button" className="btn-ghost sm" onClick={() => void reloadRecycle()} disabled={!!recycleBusy}>
                刷新
              </button>
              <button type="button" className="btn-ghost sm" onClick={() => setShowRecycle(false)}>
                收起
              </button>
            </div>
          </div>
          {recycleEntries.length === 0 ? (
            <div className="frp-empty">回收站为空。</div>
          ) : (
            <ul className="frp-list">
              {recycleEntries.map((e) => (
                <li
                  key={e.stamp}
                  className={`frp-item status-${
                    e.status === '待确认' ? 'pending' : e.status === '已恢复' ? 'restored' : 'purged'
                  }`}
                >
                  <span className="frp-id">{e.id || e.originalName}</span>
                  <span className="frp-title">{e.title || '—'}</span>
                  <span className="frp-meta">
                    {e.version ? `${e.version} · ` : ''}
                    {e.deletedBy || '—'} · {formatSavedAt(e.deletedAt)} · 原因：{e.reason}
                  </span>
                  <span className="frp-status">{e.status}</span>
                  {e.status === '待确认' && (
                    <span className="frp-ops">
                      <button
                        type="button"
                        className="btn-ghost sm"
                        onClick={() => void restoreRecycle(e)}
                        disabled={!!recycleBusy}
                      >
                        恢复
                      </button>
                      {canPurge(actor) && (
                        <button
                          type="button"
                          className="btn-link danger sm"
                          onClick={() => void purgeRecycle(e)}
                          disabled={!!recycleBusy}
                        >
                          彻底销毁
                        </button>
                      )}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 导出登记与复核：秘密 / 机密及大批量导出需库管理员复核 */}
      {showExportLog && (
        <div className="fmea-export-panel">
          <div className="fxp-head">
            <b>导出登记（待复核 {exportPending} / 共 {exportLogs.length}）</b>
            <span className="fxp-sub">
              每次导出都留痕（类型 / 条数 / 密级 / 用途 / 接收方）；导出的 CSV 末尾附带水印块
            </span>
            <div className="fxp-actions">
              <button type="button" className="btn-ghost sm" onClick={() => void reloadExportLogs()}>
                刷新
              </button>
              <button type="button" className="btn-ghost sm" onClick={() => setShowExportLog(false)}>
                收起
              </button>
            </div>
          </div>
          {exportLogs.length === 0 ? (
            <div className="fxp-empty">还没有导出记录。</div>
          ) : (
            <ul className="fxp-list">
              {exportLogs.slice(0, 20).map((l) => (
                <li key={l.id} className={`fxp-item status-${l.status === '待复核' ? 'pending' : 'done'}`}>
                  <span className="fxp-kind">{l.kind}</span>
                  <span className="fxp-meta">
                    {l.count} 条 · {l.maxConfidentiality || '—'} · 用途：{l.purpose || '—'} · 接收方：
                    {l.recipient || '—'} · {l.by || '—'} · {formatSavedAt(l.at)}
                  </span>
                  <span className="fxp-status">{l.status}</span>
                  {l.status === '待复核' && canPurge(actor) && (
                    <span className="fxp-ops">
                      <button type="button" className="btn-ghost sm" onClick={() => void reviewExport(l.id, '批准')}>
                        批准
                      </button>
                      <button type="button" className="btn-link danger sm" onClick={() => void reviewExport(l.id, '驳回')}>
                        驳回
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* 导出前登记弹窗：用途 / 接收方必填，秘密·机密与大批量导出标记为待复核 */}
      {exportReq && (
        <div className="fmea-export-overlay" role="dialog" aria-modal="true">
          <div className="fmea-export-dialog">
            <div className="fxo-title">导出登记 · {exportReq.kind}</div>
            <div className="fxo-body">
              <div className="fxo-row">
                <span>本次导出</span>
                <b>
                  {exportReq.rows.length} 条 · 最高密级 {maxConfidentialityOf(exportReq.rows)}
                </b>
              </div>
              <div className="fxo-row">
                <span>审批要求</span>
                <b className={exportNeedsApproval(exportReq.rows).required ? 'fxo-warn' : ''}>
                  {exportNeedsApproval(exportReq.rows).required
                    ? exportNeedsApproval(exportReq.rows).reason
                    : '无需复核，登记留痕即可'}
                </b>
              </div>
              <label className="fxo-field">
                <span>导出用途 *</span>
                <input
                  list="fmea-export-purposes"
                  value={exportPurpose}
                  onChange={(e) => setExportPurpose(e.target.value)}
                  placeholder="选择或填写用途"
                />
                <datalist id="fmea-export-purposes">
                  {EXPORT_PURPOSES.map((p) => (
                    <option key={p} value={p} />
                  ))}
                </datalist>
              </label>
              <label className="fxo-field">
                <span>接收方 *</span>
                <input
                  value={exportRecipient}
                  onChange={(e) => setExportRecipient(e.target.value)}
                  placeholder="部门 / 客户 / 供应商名称"
                />
              </label>
              <div className="fxo-hint">
                导出文件将追加水印（导出人、时间、密级、用途、接收方），并写入导出登记；回导时水印行自动跳过。
              </div>
            </div>
            <div className="fxo-actions">
              <button type="button" className="btn-ghost" onClick={() => setExportReq(null)} disabled={exportBusy}>
                取消
              </button>
              <button type="button" className="btn-primary" onClick={() => void confirmExport()} disabled={exportBusy}>
                {exportBusy ? '登记中…' : '导出并登记'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 我的待办：到期 / 逾期 / 待签核，逾期超 30 天标为「已升级」 */}
      {showTodos && (
        <div className="fmea-todo-panel">
          <div className="ftp-head">
            <b>我的待办（{todoSummary.total}）</b>
            <span className="ftp-sub">
              复审到期 {todoSummary.reviewDue} · {REVIEW_ALERT_DAYS} 天内 {todoSummary.reviewSoon} · 措施逾期{' '}
              {todoSummary.actionOverdue} · 待签核 {todoSummary.approvals}
              {todoSummary.escalated ? ` · 已升级 ${todoSummary.escalated}` : ''}
            </span>
            <div className="ftp-actions">
              <button type="button" className="btn-ghost sm" onClick={copyTodoText} disabled={!myTodos.length}>
                复制提醒文案
              </button>
              <button type="button" className="btn-ghost sm" onClick={pushTodoNotify} disabled={!myTodos.length}>
                再次推送
              </button>
              <button type="button" className="btn-ghost sm" onClick={() => setShowTodos(false)}>
                收起
              </button>
            </div>
          </div>
          {/* 变更生效通知：我引用过的条目被升版 / 发布 / 变更生效 */}
          {notices.length > 0 && (
            <div className="ftp-notices">
              <div className="ftp-notice-head">
                <b>变更通知（未读 {noticeUnread}）</b>
                {noticeUnread > 0 && (
                  <button type="button" className="btn-ghost sm" onClick={markNoticesRead}>
                    全部标记已读
                  </button>
                )}
              </div>
              <ul>
                {notices.slice(0, 6).map((n) => (
                  <li key={n.id} className={n.read ? 'ftp-notice read' : 'ftp-notice'}>
                    <button
                      type="button"
                      className="ftp-notice-title"
                      onClick={() => {
                        selectRecordById(n.itemId);
                        setShowTodos(false);
                      }}
                      title={n.message}
                    >
                      {n.itemId} · {n.title || '未命名条目'} 已{n.action}
                      {n.prevVersion && n.version ? `（${n.prevVersion} → ${n.version}）` : ''}
                    </button>
                    <span className="ftp-notice-time">{formatSavedAt(n.at)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {myTodos.length === 0 ? (
            <div className="ftp-empty">当前没有与您相关的待办（复审到期 / 措施逾期 / 待签核）。</div>
          ) : (
            <ul className="ftp-list">
              {myTodos.map((t: FmeaTodo) => (
                <li key={`${t.kind}-${t.id}`} className={t.escalated ? 'ftp-item escalated' : 'ftp-item'}>
                  <span className={`ftp-kind kind-${t.kind}`}>{t.label}</span>
                  <button
                    type="button"
                    className="ftp-title"
                    onClick={() => {
                      selectRecordById(t.id);
                      setShowTodos(false);
                    }}
                    title={`定位到 ${t.id}`}
                  >
                    {t.id} · {t.title || '未命名条目'}
                  </button>
                  <span className="ftp-meta">
                    {t.dueAt ? `到期 ${t.dueAt}` : ''}
                    {t.days !== null
                      ? `（${t.days < 0 ? `逾期 ${Math.abs(t.days)} 天` : `还有 ${t.days} 天`}）`
                      : ''}
                    {t.owner ? ` · 负责人 ${t.owner}` : ''}
                    {t.project ? ` · ${t.project}` : ''}
                  </span>
                  {t.escalated && <span className="ftp-esc">已升级 · {t.escalateTo}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* P2：KPI 看板（按当前筛选统计，所有角色可见） */}
      {showKpi && (
        <FmeaKpiPanel
          records={kpiRecords}
          onExport={(text: string, fileName: string) =>
            beginExport('KPI 看板', kpiRecords, async (meta) =>
              downloadCsvBlob(withExportWatermark(text, meta), fileName),
            )
          }
          onClose={() => setShowKpi(false)}
          onSelect={(id) => {
            const target = loaded.find((x) => x.rec.id === id);
            if (!target) return;
            setView('tree');
            setSelectedPath(target.file.fullPath);
            setEditDraft(null);
            setEditIssues([]);
            clearUnsaved();
          }}
        />
      )}

      {error && <div className="login-error">{error}</div>}

      <div
        className="fmea-body"
        ref={pane.containerRef}
        style={{ gridTemplateColumns: `${pane.width}px 10px minmax(0, 1fr)`, columnGap: 0 }}
      >
        <div className="fmea-tree-card fmea-tree-left">
          <div className="fmea-tree-head">
            <h3>FMEA 目录</h3>
            <span className="small muted">默认只显示大类，逐级展开</span>
            <span className="lib-count">
              {filtered.length} 条{hasFilter ? '（筛选后）' : ''}
            </span>
            {openNodes.size > 0 ? (
              <button className="btn-link" onClick={collapseAll}>
                全部折叠
              </button>
            ) : tree.length > 0 ? (
              <button className="btn-link" onClick={expandAll}>
                全部展开
              </button>
            ) : null}
          </div>
          {tree.length === 0 && (
            <div className="empty-hint">
              {files.length === 0
                ? IS_STANDARD
                  ? 'FMEA库暂无记录，请联系管理员导入'
                  : 'FMEA库暂无记录。到「FMEA 导入」把技术中心的案例表导入即可'
                : '没有匹配的案例。试试：开裂 / 漏油 / 卡扣 / PP-T20，或清除筛选条件'}
            </div>
          )}
          <div className="fmea-tree fmea-tree-root">
            {tree.map((sys) => {
              const sysKey = `system|${sys.key}`;
              const sysOpen = openNodes.has(sysKey);
              return (
                <div className="fmea-tree-system" key={sys.key}>
                  <button
                    className="fmea-tree-row system"
                    onClick={() => toggleNode(sysKey)}
                    title={sys.label}
                  >
                    <span className="fmea-tree-chev">{sysOpen ? '▾' : '▸'}</span>
                    <span className="fmea-tree-label fmea-tree-sys-label">{sys.label}</span>
                    <span className="fmea-tree-count">{sys.count}</span>
                  </button>
                  {sysOpen &&
                    sys.majors.map((major) => {
                      const majorKey = `major|${sys.key}|${major.key}`;
                      const majorOpen = openNodes.has(majorKey);
                      return (
                        <div className="fmea-tree-major" key={major.key}>
                          <div
                            className="fmea-tree-row major"
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleNode(majorKey)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleNode(majorKey);
                              }
                            }}
                            title={major.label}
                          >
                            <span className="fmea-tree-chev">{majorOpen ? '▾' : '▸'}</span>
                            <span className="fmea-tree-code">{classCode(major.key)}</span>
                            <span className="fmea-tree-label">{major.label.replace(/^[A-J]\s*/, '')}</span>
                            <button
                              type="button"
                              className="fmea-tree-act"
                              disabled={wsBusy}
                              title="预览并归并本产品族条目的标准主词"
                              onClick={(e) => {
                                e.stopPropagation();
                                openMergePreview(
                                  major.label,
                                  major.minors.flatMap((m) => m.items.map((i) => i.rec)),
                                );
                              }}
                            >
                              归并
                            </button>
                            <span className="fmea-tree-count">{major.count}</span>
                          </div>
                          {majorOpen &&
                            major.minors.map((minor) => {
                              const minorKey = `minor|${sys.key}|${major.key}|${minor.key}`;
                              const minorOpen = openNodes.has(minorKey);
                              return (
                                <div className="fmea-tree-minor-wrap" key={minor.key}>
                                  <div
                                    className="fmea-tree-row minor"
                                    role="button"
                                    tabIndex={0}
                                    onClick={() => toggleNode(minorKey)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter' || e.key === ' ') {
                                        e.preventDefault();
                                        toggleNode(minorKey);
                                      }
                                    }}
                                    title={minor.label}
                                  >
                                    <span className="fmea-tree-chev">{minorOpen ? '▾' : '▸'}</span>
                                    <span className="fmea-tree-code">{classCode(minor.key)}</span>
                                    <span className="fmea-tree-label">{minor.label.replace(/^[A-J]\d{2}\s*/, '')}</span>
                                    <button
                                      type="button"
                                      className="fmea-tree-act"
                                      disabled={wsBusy}
                                      title="预览并归并本部件小类条目的标准主词"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        openMergePreview(
                                          minor.label,
                                          minor.items.map((i) => i.rec),
                                        );
                                      }}
                                    >
                                      归并
                                    </button>
                                    <span className="fmea-tree-count">{minor.items.length}</span>
                                  </div>
                                  {minorOpen && (
                                    <div className="fmea-tree-items">
                                      {minor.items.map(({ file, rec, risk }) => {
                                        const isSelected = selectedPath === file.fullPath;
                                        const isMatched =
                                          !!query ||
                                          systemFilter !== 'all' ||
                                          productFilter !== 'all' ||
                                          categoryFilter !== 'all' ||
                                          riskFilter !== 'all' ||
                                          apFilter !== 'all' ||
                                          statusFilter !== 'all' ||
                                          yearFilter !== 'all' ||
                                          layerFilter !== 'all' ||
                                          entryTypeFilter !== 'all' ||
                                          methodVersionFilter !== 'all' ||
                                          confidentialityFilter !== 'all' ||
                                          dueReviewOnly ||
                                          overdueActionOnly ||
                                          pendingChangeOnly;
                                        const dueReview = isReviewDue(rec, today);
                                        const actionOverdue = isActionOverdue(rec, today);
                                        const cls = ['fmea-tree-item'];
                                        if (isSelected) cls.push('active');
                                        if (isMatched) cls.push('matched');
                                        return (
                                          <button
                                            key={file.fullPath}
                                            className={cls.join(' ')}
                                            onClick={() => {
                                              setSelectedPath(file.fullPath);
                                              setEditDraft(null);
                                              setEditIssues([]);
                                              clearUnsaved();
                                            }}
                                            title={`${rec.failureMode}  —  点击查看详情`}
                                          >
                                            <span className={`fmea-risk ${riskClass(risk)}`}>{risk || '未分级'}</span>
                                            {rec.apLevel && (
                                              <span className={`fmea-ap ${rec.apLevel}`} title={AP_META[rec.apLevel as ApLevel]?.hint}>
                                                AP {rec.apLevel}
                                              </span>
                                            )}
                                            {rec.failureCode && <span className="fmea-code">{classCode(rec.failureCode)}</span>}
                                            <span className="fmea-mini-tag" title={`层级：${rec.layer || '案例层'}`}>
                                              {rec.layer || '案例层'}
                                            </span>
                                            <span className="fmea-mini-tag" title={`条目类型：${rec.entryType || '案例'}`}>
                                              {rec.entryType || '案例'}
                                            </span>
                                            <span
                                              className="fmea-mini-tag"
                                              title={`版本号：${recordVersion(rec)}（第 ${rec.revision} 次修订）`}
                                            >
                                              {recordVersion(rec)}
                                            </span>
                                            {/* P2：家族层 / 模板 / 被复用徽标 */}
                                            {rec.layer === '家族层' && (
                                              <span className="fmea-reuse-tag family" title="家族层条目：新项目可按族复用骨架">
                                                家族
                                              </span>
                                            )}
                                            {rec.entryType === '模板' && (
                                              <span className="fmea-reuse-tag tpl" title="模板条目：新建条目时可直接套用">
                                                模板
                                              </span>
                                            )}
                                            {(reuseCounts[rec.id] || 0) > 0 && (
                                              <span
                                                className="fmea-reuse-tag count"
                                                title={`被其他条目复用 ${reuseCounts[rec.id]} 次`}
                                              >
                                                复用 {reuseCounts[rec.id]}
                                              </span>
                                            )}
                                            {rec.confidentiality && rec.confidentiality !== '内部' && (
                                              <span className="fmea-mini-tag conf" title={`密级：${rec.confidentiality}`}>
                                                {rec.confidentiality}
                                              </span>
                                            )}
                                            {chainInfo[rec.id] && chainInfo[rec.id].size > 1 && (
                                              <span
                                                className="fmea-chain-tag"
                                                title={`失效链 ${chainInfo[rec.id].chainNo}/${chainInfo[rec.id].size}（同组：${chainInfo[rec.id].otherIds.join('、')}）`}
                                              >
                                                链 {chainInfo[rec.id].chainNo}/{chainInfo[rec.id].size}
                                              </span>
                                            )}
                                            {dueReview && (
                                              <span className="fmea-due-tag" title={`下次复审日期：${rec.reviewDueAt}`}>
                                                复审到期
                                              </span>
                                            )}
                                            {actionOverdue && (
                                              <span className="fmea-overdue-tag" title={`计划完成日期：${rec.actionPlanDate}`}>
                                                措施逾期
                                              </span>
                                            )}
                                            {hasPendingChange(rec.changes) && (
                                              <span className="fmea-change-tag" title="有变更单等待批准">
                                                变更待批
                                              </span>
                                            )}
                                            <span className="fmea-tree-item-mode">
                                              {highlight(shortText(rec.failureMode, 44), queryTerms)}
                                            </span>
                                            <span className="fmea-tree-item-meta">
                                              {rec.machine || '通用'} · {rec.id} · {recordYear(rec)}年
                                            </span>
                                            {rec.citations.length > 0 && (
                                              <span className="fmea-use small">引用{rec.citations.length}</span>
                                            )}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                        </div>
                      );
                    })}
                </div>
              );
            })}
          </div>
        </div>

        <div
          className="pane-divider"
          onMouseDown={pane.onMouseDown}
          onDoubleClick={pane.reset}
          title="按住左右拖动可调整两侧宽度，双击恢复默认"
        />

        <div className="fmea-detail fmea-detail-right">
          {/* 工作表视图：占满右栏，从 filtered 数据聚合 */}
          {view === 'worksheet' ? (
            <>
              <div className="fmea-worksheet-summary">
                <div className="ws-sum-card">
                  <div className="ws-sum-num">{worksheet.summary.totalRecords}</div>
                  <div className="ws-sum-lbl">条目数</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num green">{worksheet.summary.published}</div>
                  <div className="ws-sum-lbl">已发布</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num blue">{worksheet.summary.review}</div>
                  <div className="ws-sum-lbl">评审中</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num orange">{worksheet.summary.draft}</div>
                  <div className="ws-sum-lbl">草稿</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num red">{worksheet.summary.h}</div>
                  <div className="ws-sum-lbl">AP H</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num amber">{worksheet.summary.m}</div>
                  <div className="ws-sum-lbl">AP M</div>
                </div>
                <div className="ws-sum-card">
                  <div className="ws-sum-num green">{worksheet.summary.l}</div>
                  <div className="ws-sum-lbl">AP L</div>
                </div>
              </div>

              {/* 批量状态推进工具条 */}
              <div className="ws-batchbar">
                <label className="ws-check-all">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && filtered.every((x) => wsSelectedSet.has(x.rec.id))}
                    onChange={(e) => {
                      const ids = filtered.map((x) => x.rec.id);
                      if (e.target.checked) {
                        toggleWsGroup(ids);
                      } else {
                        setWsSelected((prev) => prev.filter((id) => !ids.includes(id)));
                      }
                    }}
                    disabled={filtered.length === 0 || wsBusy}
                  />
                  全选当前结果
                </label>
                <span className="ws-batch-count">
                  已选 <b>{wsSelected.length}</b> 条
                </span>
                {([
                  ['review', '提交评审'],
                  ['published', '发布'],
                  ['applied', '应用中'],
                  ['reviewDue', '待复审'],
                  ['revised', '已修订'],
                  ['draft', '打回草稿'],
                  ['voided', '作废'],
                  ['archived', '归档'],
                ] as Array<[FmeaStatus, string]>).map(([target, label]) => {
                  const n = wsBatchTargets[target];
                  return (
                    <button
                      key={target}
                      type="button"
                      className={`btn-ghost sm fmea-transit-btn to-${target}`}
                      disabled={wsBusy || n === 0}
                      title={
                        n === 0
                          ? '所选条目当前状态或您的角色不允许该操作'
                          : `将 ${n} 条转为「${FMEA_STATUS_META[target].label}」`
                      }
                      onClick={() => batchTransit(target)}
                    >
                      {label}（{n}）
                    </button>
                  );
                })}
                {wsSelected.length > 0 && (
                  <button
                    type="button"
                    className="btn-ghost sm"
                    onClick={exportSelectedCsv}
                    disabled={wsBusy}
                    title="导出当前勾选的条目（工作表分组格式）"
                  >
                    导出所选（{wsSelected.length}）
                  </button>
                )}
                {wsSelected.length > 0 && (
                  <button
                    type="button"
                    className="btn-link sm"
                    onClick={() => setWsSelected([])}
                    disabled={wsBusy}
                  >
                    清空选择
                  </button>
                )}
                {wsBusy && <span className="ws-busy">处理中…</span>}
              </div>

              {worksheet.systems.length === 0 && (
                <div className="preview-empty">
                  <div className="pe-icon">⊟</div>
                  <div className="pe-title">当前筛选下没有 FMEA 条目</div>
                  <div className="pe-sub">试试清除筛选，或先到「FMEA导入」页批量入库。</div>
                </div>
              )}

              {worksheet.systems.map((sg) => {
                const sysOpen = openSys[sg.systemKey] !== false;
                return (
                  <div key={sg.systemKey} className="fmea-worksheet-system">
                    <button
                      type="button"
                      className="ws-sys-head"
                      onClick={() => setOpenSys((prev) => ({ ...prev, [sg.systemKey]: !sysOpen }))}
                    >
                      <span className="ws-chev">{sysOpen ? '▾' : '▸'}</span>
                      <span className="ws-sys-name">{sg.systemLabel}</span>
                      <span className="ws-sys-count">{sg.totalRows} 条</span>
                      <span className="ws-ap-bar">
                        <span className="h" style={{ width: `${(sg.h / Math.max(sg.totalRows, 1)) * 100}%` }} />
                        <span className="m" style={{ width: `${(sg.m / Math.max(sg.totalRows, 1)) * 100}%` }} />
                        <span className="l" style={{ width: `${(sg.l / Math.max(sg.totalRows, 1)) * 100}%` }} />
                        <span className="u" style={{ width: `${(sg.unknown / Math.max(sg.totalRows, 1)) * 100}%` }} />
                      </span>
                      <span className="ws-ap-label">
                        H {sg.h} · M {sg.m} · L {sg.l}
                        {sg.unknown > 0 && <span className="u"> · 未知 {sg.unknown}</span>}
                      </span>
                    </button>
                    {sysOpen &&
                      sg.families.map((fg) => {
                        const famKey = `${sg.systemKey}>>${fg.majorKey}`;
                        const famOpen = openFam[famKey] !== false;
                        return (
                          <div key={fg.majorKey} className="ws-fam">
                            <div className="ws-fam-head">
                              <button
                                type="button"
                                className="ws-fam-toggle"
                                onClick={() => setOpenFam((prev) => ({ ...prev, [famKey]: !famOpen }))}
                              >
                                <span className="ws-chev">{famOpen ? '▾' : '▸'}</span>
                                <span className="ws-fam-code">{fg.majorKey.split(' ')[0]}</span>
                                <span className="ws-fam-name">{fg.majorLabel}</span>
                                <span className="ws-fam-count">{fg.totalRows}</span>
                                <span className="ws-ap-mini">
                                  <span className="h">{fg.h}</span>
                                  <span className="m">{fg.m}</span>
                                  <span className="l">{fg.l}</span>
                                </span>
                              </button>
                              <button
                                type="button"
                                className="btn-ghost sm ws-fam-act"
                                disabled={wsBusy}
                                title="预览并归并本产品族下所有条目的失效模式/原因/后果主词（不改原文）"
                                onClick={() =>
                                  openMergePreview(
                                    fg.majorLabel,
                                    fg.parts.flatMap((p) => p.rows.map((r) => r.rec)),
                                  )
                                }
                              >
                                词表归并
                              </button>
                            </div>
                            {famOpen && (
                              <div className="ws-parts">
                                {fg.parts.map((pg) => (
                                  <div key={pg.partKey} className="ws-part">
                                    <div className="ws-part-head">
                                      <span className="ws-part-name">{pg.part}</span>
                                      <span className="ws-part-count">{pg.rows.length} 条</span>
                                      <span className="ws-ap-mini">
                                        <span className="h">{pg.h}</span>
                                        <span className="m">{pg.m}</span>
                                        <span className="l">{pg.l}</span>
                                        {pg.unknown > 0 && <span className="u">{pg.unknown}</span>}
                                      </span>
                                      <button
                                        type="button"
                                        className="btn-link sm ws-part-act"
                                        disabled={wsBusy}
                                        title={`预览并归并「${pg.part}」下所有条目的主词（不改原文）`}
                                        onClick={() =>
                                          openMergePreview(
                                            pg.part,
                                            pg.rows.map((r) => r.rec),
                                          )
                                        }
                                      >
                                        归并
                                      </button>
                                    </div>
                                    <table className="ws-table">
                                      <thead>
                                        <tr>
                                          <th style={{ width: 30 }}>
                                            <input
                                              type="checkbox"
                                              checked={
                                                pg.rows.length > 0 &&
                                                pg.rows.every(({ rec }) => wsSelectedSet.has(rec.id))
                                              }
                                              onChange={() => toggleWsGroup(pg.rows.map(({ rec }) => rec.id))}
                                              disabled={wsBusy}
                                              title="全选本部件"
                                            />
                                          </th>
                                          <th style={{ width: 70 }}>编号</th>
                                          <th style={{ width: 50 }}>状态</th>
                                          <th style={{ width: 46 }}>AP</th>
                                          <th style={{ width: 26 }}>S</th>
                                          <th style={{ width: 26 }}>O</th>
                                          <th style={{ width: 26 }}>D</th>
                                          <th>失效模式</th>
                                          <th>失效原因</th>
                                          <th style={{ width: 50 }}>风险</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {pg.rows.map(({ rec }) => (
                                          <tr
                                            key={rec.id}
                                            className={`ws-row${wsSelectedSet.has(rec.id) ? ' ws-row-selected' : ''}`}
                                            style={{ cursor: 'pointer' }}
                                            onClick={() => {
                                              const entry = loaded.find((x) => x.rec.id === rec.id);
                                              if (entry) {
                                                setView('tree');
                                                setSelectedPath(entry.file.fullPath);
                                              }
                                            }}
                                          >
                                            <td onClick={(e) => e.stopPropagation()}>
                                              <input
                                                type="checkbox"
                                                checked={wsSelectedSet.has(rec.id)}
                                                onChange={() => toggleWsSelected(rec.id)}
                                                disabled={wsBusy}
                                              />
                                            </td>
                                            <td className="ws-id">{rec.id}</td>
                                            <td>
                                              <span className={`fmea-status-chip sm fmea-status-${rec.status}`}>
                                                {FMEA_STATUS_META[rec.status as FmeaStatus]?.label || rec.status}
                                              </span>
                                            </td>
                                            <td>
                                              {rec.apLevel ? (
                                                <span className={`fmea-ap ${rec.apLevel}`}>AP {rec.apLevel}</span>
                                              ) : (
                                                <span className="ws-u">—</span>
                                              )}
                                            </td>
                                            <td>{rec.severity || '—'}</td>
                                            <td>{rec.occurrence || '—'}</td>
                                            <td>{rec.detection || '—'}</td>
                                            <td>{rec.failureMode}</td>
                                            <td>{rec.failureCause}</td>
                                            <td>
                                              <span className={`fmea-risk ${rec.riskLevel || '未分级'}`}>
                                                {rec.riskLevel || '未分级'}
                                              </span>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
            </>
          ) : (
            <>
              {!record && !editDraft && (
            <div className="preview-empty">
              <div className="pe-icon">◫</div>
              <div className="pe-title">从左侧目录选择一条 FMEA</div>
              <div className="pe-sub">
                每条案例按「一句话结论 → 失效链 → 设计规避 → 措施与验证」一屏展开，可引用到当前项目留痕。
              </div>
            </div>
          )}

          {record && !editDraft && (
            <>
              <div className="fmea-detail-head">
                <h3>
                  {record.machine || '通用'} · {record.part || '未分类'}
                </h3>
                <div className="preview-meta">
                  <span className="chip">{record.id}</span>
                  <button className="btn-ghost sm" onClick={copyCard}>
                    复制卡片
                  </button>
                  {!IS_STANDARD && isReuseSource(record) && canReuseSource(record, actor) && (
                    <button
                      className="btn-ghost sm"
                      onClick={() => openReuseDialog(record)}
                      disabled={reusing}
                      title={`复制该${record.layer === '家族层' ? '家族层骨架' : '模板'}到项目层 / 案例层，登记复用关系`}
                    >
                      从此条目派生
                    </button>
                  )}
                  <button
                    className="btn-ghost sm"
                    onClick={downloadCsv}
                    title={canExport(record, actor) ? '导出单条 CSV' : '当前密级不允许导出'}
                  >
                    下载 CSV
                  </button>
                  {!IS_STANDARD && (
                    <button
                      className="btn-ghost sm"
                      onClick={startEdit}
                      disabled={saving || !canEdit(record, actor)}
                      title={
                        canEdit(record, actor)
                          ? '编辑并升版保存'
                          : `当前角色（${FMEA_ROLE_META[resolveFmeaRole(actor)].label}）无权编辑该记录`
                      }
                    >
                      编辑
                    </button>
                  )}
                  {!IS_STANDARD && (
                    <button
                      className="btn-link danger sm"
                      onClick={() => selected && removeRecord(selected.file)}
                      disabled={busy}
                      title={
                        record && canDelete(record, actor)
                          ? '移入回收站（保留原文件，需库管理员确认后才销毁）'
                          : '当前角色无权删除该条目（需库管理员，或家族负责人处理基础层 / 家族层）'
                      }
                    >
                      移入回收站
                    </button>
                  )}
                </div>
              </div>

              {/* 结构树定位条：一眼看清本案例在产品族五层结构中的位置 */}
              <div className="fmea-breadcrumb">
                <span className="fmea-bc-label">位置：</span>
                <span className="fmea-bc-crumb">{record.system && record.system !== '自定义' ? record.system : '进气系统'}</span>
                <span className="fmea-bc-sep">›</span>
                <span className="fmea-bc-crumb">
                  {productMajorOf(record) || '未分类'}
                </span>
                {productMinorOf(record) && (
                  <>
                    <span className="fmea-bc-sep">›</span>
                    <span className="fmea-bc-crumb">{productMinorOf(record)}</span>
                  </>
                )}
                <span className="fmea-bc-sep">›</span>
                <span className="fmea-bc-curr">{record.part || '未分类部件'}</span>
              </div>

              {/* 失效链归组：同一来源条目的多条失效链，可直接切换 */}
              {(() => {
                const info = chainInfo[record.id];
                if (!info || info.size < 2) return null;
                return (
                  <div className="fmea-chain-switch">
                    <span className="fcs-label">
                      失效链 {info.chainNo}/{info.size}（组键 {info.groupId}）：
                    </span>
                    {info.otherIds.map((id) => (
                      <button
                        key={id}
                        type="button"
                        className="fcs-item"
                        onClick={() => selectRecordById(id)}
                        title={`切换到 ${id}（链 ${chainInfo[id]?.chainNo ?? '?'}）`}
                      >
                        链 {chainInfo[id]?.chainNo ?? '?'} · {id}
                      </button>
                    ))}
                  </div>
                );
              })()}

              {/* 旧版本只读归档：升版前的快照，可点开只读查看或导出 */}
              {historyList.length > 0 && (
                <div className="fmea-version-bar">
                  <span className="fvb-label">历史版本（{historyList.length}）：</span>
                  {historyList.slice(0, 10).map((v) => (
                    <button
                      key={v.name}
                      type="button"
                      className="fvb-item"
                      onClick={() => openVersion(v)}
                      disabled={versionBusy}
                      title={`${v.name} · 归档于 ${formatSavedAt(v.savedAt)}（只读）`}
                    >
                      {v.version || `r${v.revision}`}
                    </button>
                  ))}
                  {historyList.length > 10 && <span className="fvb-more">仅显示最近 10 个</span>}
                </div>
              )}

              {/* 证据附件：文件本体留在库内 _attachments，记录只存索引，打开即用系统程序 */}
              <div className="fmea-attach">
                <div className="fmea-attach-head">
                  <span className="fa-title">证据附件（{(record.attachments || []).length}）</span>
                  {canEdit(record, actor) && (
                    <button type="button" className="btn-ghost sm" onClick={addAttachments} disabled={saving}>
                      上传附件
                    </button>
                  )}
                  <span className="fa-hint">试验报告 / 检验记录 / 路试照片 / 数据表，单个 ≤ 50 MB</span>
                </div>
                {(record.attachments || []).length === 0 ? (
                  <div className="fa-empty">暂无附件：建议把措施验证证据（试验报告、检验记录、路试照片）留存到条目。</div>
                ) : (
                  <ul className="fa-list">
                    {(record.attachments || []).map((att) => (
                      <li key={att.path} className="fa-item">
                        <button type="button" className="fa-name" onClick={() => openAttachment(att)} title={att.path}>
                          {att.name}
                        </button>
                        <span className="fa-meta">
                          {formatSize(att.size)}
                          {att.addedBy ? ` · ${att.addedBy}` : ''}
                          {att.addedAt ? ` · ${formatSavedAt(att.addedAt)}` : ''}
                        </span>
                        {canEdit(record, actor) && (
                          <button
                            type="button"
                            className="fa-del"
                            onClick={() => detachAttachment(att)}
                            title="从条目移除（文件本体保留在库内，可追溯）"
                          >
                            移除
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="fmea-summary">
                {/* 状态 tag（四级着色） */}
                <span
                  className={`fmea-status-chip fmea-status-${record.status}`}
                  title={FMEA_STATUS_META[record.status as FmeaStatus]?.hint || ''}
                >
                  {statusMeta(record.status as FmeaStatus)?.label || record.status}
                </span>
                <span className={`fmea-risk ${riskClass(riskOf(record))}`}>
                  {riskOf(record) || '未分级'}风险
                </span>
                {record.system && record.system !== '自定义' && <span className="chip">系统：{record.system}</span>}
                <span className="chip">
                  产品分类：{productMajorOf(record)}
                  {productMinorOf(record) ? ` / ${productMinorOf(record)}` : ''}
                </span>
                {record.failureCode && <span className="fmea-code">{record.failureCode}</span>}
                {record.causeCode && <span className="fmea-code cause">{record.causeCode}</span>}
                {record.failureCategory && <span className="fmea-cat">{record.failureCategory}</span>}
                {record.causeCategory && <span className="fmea-cat">原因：{record.causeCategory}</span>}
                {record.material && <span className="chip">材料：{record.material}</span>}
                {record.owner && <span className="chip">责任人：{record.owner}</span>}
                {record.recordDate && <span className="chip">记录时间：{record.recordDate}</span>}
                <span className="chip">层级：{record.layer || '案例层'}</span>
                <span className="chip">类型：{record.entryType || '案例'}</span>
                <span className="chip">方法版本：{record.methodVersion || '企业旧版'}</span>
                <span className="chip">密级：{record.confidentiality || '内部'}</span>
                {(record.severity || record.occurrence || record.detection) && (
                  <span className="chip">
                    S/O/D：{record.severity || '—'}/{record.occurrence || '—'}/{record.detection || '—'}
                    {fmeaRpn(record) !== null ? ` · RPN ${fmeaRpn(record)}` : ''}
                  </span>
                )}
                {isReviewDue(record, today) && (
                  <span className="fmea-due-tag" title="已到下次复审日期，需确认结论是否仍然有效">
                    复审到期 · {record.reviewDueAt}
                  </span>
                )}
                {isReviewSoon(record, today, REVIEW_ALERT_DAYS) && (
                  <span className="fmea-due-tag" title={`距离下次复审日期不足 ${REVIEW_ALERT_DAYS} 天，可提前安排复核`}>
                    复审临近 · {record.reviewDueAt}
                  </span>
                )}
                {chainInfo[record.id] && chainInfo[record.id].size > 1 && (
                  <span
                    className="fmea-chain-tag"
                    title={`失效链 ${chainInfo[record.id].chainNo}/${chainInfo[record.id].size}，组键 ${chainInfo[record.id].groupId}`}
                  >
                    链 {chainInfo[record.id].chainNo}/{chainInfo[record.id].size}
                  </span>
                )}
                {/* 两级签核留痕：审核 / 批准人与电子签名串 */}
                {(() => {
                  const st = signoffState(record);
                  return (
                    <>
                      {st.review && (
                        <span className="fmea-signoff-chip" title={st.review.signature}>
                          审核 · {st.review.byDisplay}
                        </span>
                      )}
                      {st.approve && (
                        <span className="fmea-signoff-chip" title={st.approve.signature}>
                          批准 · {st.approve.byDisplay}
                        </span>
                      )}
                    </>
                  );
                })()}
                {isActionOverdue(record, today) && (
                  <span className="fmea-overdue-tag" title="计划完成日期已过，措施尚未完成/关闭">
                    措施逾期 · {record.actionPlanDate}
                  </span>
                )}
                {hasPendingChange(record.changes) && (
                  <span className="fmea-change-tag" title="有变更单处于审批中，修改尚未生效">
                    变更待批准 · {pendingChangeCount(record.changes)}
                  </span>
                )}
                {record.apLevel && (
                  <span className={`fmea-ap ${record.apLevel}`} title={AP_META[record.apLevel as ApLevel]?.hint}>
                    AP {record.apLevel} · {AP_META[record.apLevel as ApLevel]?.fullLabel}
                  </span>
                )}
                <span className="chip">被引用 {record.citations.length} 次</span>
                <span className="fmea-cite">
                  <select
                    className="tu-project"
                    value={citeProjectId}
                    onChange={(e) => setCiteProjectId(e.target.value)}
                    disabled={!projects.length || saving}
                  >
                    {projects.length === 0 && <option value="">暂无项目</option>}
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    className="fmea-cite-note"
                    value={citeNote}
                    onChange={(e) => setCiteNote(e.target.value)}
                    placeholder="引用说明（用于哪个零部件 / 为什么引用）"
                    maxLength={200}
                    disabled={saving}
                  />
                  <button
                    className="btn-primary sm"
                    onClick={citeToProject}
                    disabled={saving || !projects.length}
                  >
                    引用到当前项目
                  </button>
                </span>
              </div>

              {/* 措施前后对比区：同时有前与后 S/O/D 时才展示（主字段=措施前，*Before 字段=措施后） */}
              {(() => {
                const hasBefore = hasAfterRatings(record); // 主 S/O/D = 措施前评分
                const hasAfter = hasBeforeRatings(record); // *Before 字段 = 措施后评分
                if (!hasBefore || !hasAfter) {
                  // 措施实际做了但没留痕评分时，只显示实际措施 vs 建议措施
                  if (!record.measureActual) return null;
                  return (
                    <div className="fmea-block">
                      <h4>措施落地对比</h4>
                      <table className="fmea-table">
                        <thead>
                          <tr>
                            <th>建议措施</th>
                            <th>实际采取的措施</th>
                          </tr>
                        </thead>
                        <tbody>
                          <tr>
                            <td>{record.action || '—'}</td>
                            <td>{record.measureActual}</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  );
                }
                // 完整对比：措施前 = 主字段（severity 等），措施后 = *Before 字段
                const bS = Number(record.severity);
                const bO = Number(record.occurrence);
                const bD = Number(record.detection);
                const bRpn = bS * bO * bD;
                const bAp: ApLevel = (record.apLevel || computeAp(bS, bO, bD)) as ApLevel;
                const bRisk: RiskLevel = bAp === 'H' ? '高' : bAp === 'M' ? '中' : '低';
                const aS = Number(record.severityBefore);
                const aO = Number(record.occurrenceBefore);
                const aD = Number(record.detectionBefore);
                const aRpn = aS * aO * aD;
                const aAp: ApLevel = computeAp(aS, aO, aD);
                const aRisk: RiskLevel = aAp === 'H' ? '高' : aAp === 'M' ? '中' : '低';
                const delta = apDelta(bAp, aAp);
                const rpnDelta = bRpn - aRpn; // 正数表示改善
                const fmtDelta = (before: number, after: number) => {
                  if (after === before) return null;
                  return {
                    label: after < before ? '↓' : after > before ? '↑' : '→',
                    cls: after < before ? 'improve' : after > before ? 'regress' : '',
                  };
                };
                return (
                  <div className="fmea-block fmea-compare-block">
                    <h4>
                      措施前后对比
                      {delta !== 'unknown' && delta !== 'same' && (
                        <span className={`fmea-compare-badge ${delta}`}>
                          {delta === 'improve' ? '✓ 风险降低' : '⚠ 风险恶化'}
                        </span>
                      )}
                    </h4>
                    <table className="fmea-table fmea-compare-table">
                      <thead>
                        <tr>
                          <th></th>
                          <th className="col-before">措施前</th>
                          <th>↓</th>
                          <th className="col-after">措施后</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td className="row-label">S 严重度</td>
                          <td className="col-before">{bS}</td>
                          <td className={`delta ${fmtDelta(bS, aS)?.cls}`}>{fmtDelta(bS, aS)?.label || '—'}</td>
                          <td className="col-after">{aS}</td>
                        </tr>
                        <tr>
                          <td className="row-label">O 频度</td>
                          <td className="col-before">{bO}</td>
                          <td className={`delta ${fmtDelta(bO, aO)?.cls}`}>{fmtDelta(bO, aO)?.label || '—'}</td>
                          <td className="col-after">{aO}</td>
                        </tr>
                        <tr>
                          <td className="row-label">D 探测度</td>
                          <td className="col-before">{bD}</td>
                          <td className={`delta ${fmtDelta(bD, aD)?.cls}`}>{fmtDelta(bD, aD)?.label || '—'}</td>
                          <td className="col-after">{aD}</td>
                        </tr>
                        <tr className="row-ap">
                          <td className="row-label">AP 优先级</td>
                          <td className="col-before">
                            <span className={`fmea-ap ${bAp}`}>AP {bAp} · {AP_META[bAp].fullLabel}</span>
                          </td>
                          <td className={`delta ${delta === 'improve' ? 'improve' : delta === 'regress' ? 'regress' : ''}`}>
                            {delta === 'improve' ? '✓' : delta === 'regress' ? '⚠' : '→'}
                          </td>
                          <td className="col-after">
                            <span className={`fmea-ap ${aAp}`}>AP {aAp} · {AP_META[aAp].fullLabel}</span>
                          </td>
                        </tr>
                        <tr>
                          <td className="row-label">RPN</td>
                          <td className="col-before">{bRpn}</td>
                          <td className={`delta ${rpnDelta > 0 ? 'improve' : rpnDelta < 0 ? 'regress' : ''}`}>
                            {rpnDelta > 0 ? `↓ ${rpnDelta}` : rpnDelta < 0 ? `↑ ${-rpnDelta}` : '—'}
                          </td>
                          <td className="col-after">{aRpn}</td>
                        </tr>
                        <tr>
                          <td className="row-label">风险等级</td>
                          <td className={`col-before risk-${bRisk}`}>{bRisk}</td>
                          <td className="delta">—</td>
                          <td className={`col-after risk-${aRisk}`}>{aRisk}</td>
                        </tr>
                      </tbody>
                    </table>

                    <div className="fmea-compare-measures">
                      <div className="fmea-measure-col">
                        <div className="fmea-measure-label">建议措施</div>
                        <div className="fmea-measure-body">{record.action || '—'}</div>
                      </div>
                      <div className="fmea-measure-col">
                        <div className="fmea-measure-label">实际采取的措施</div>
                        <div className="fmea-measure-body">{record.measureActual || '（未回填，可在编辑页补充）'}</div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {record.conclusion && (
                <div className="fmea-conclusion">
                  <span className="fmea-conclusion-label">一句话结论</span>
                  <p>{record.conclusion}</p>
                </div>
              )}

              <div className="fmea-chain">
                <div className="fmea-chain-cell cause">
                  <div className="fmea-chain-label">① 失效起因 / 机理</div>
                  <ul className="fmea-bullets">
                    {(bullets(record.failureCause).length ? bullets(record.failureCause) : ['未填写']).map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </div>
                <div className="fmea-arrow">→</div>
                <div className="fmea-chain-cell mode">
                  <div className="fmea-chain-label">② 失效模式</div>
                  <div className="fmea-chain-text">{record.failureMode}</div>
                  <FmeaImageCell value={record.failureModeImage} />
                </div>
                <div className="fmea-arrow">→</div>
                <div className="fmea-chain-cell effect">
                  <div className="fmea-chain-label">③ 失效后果</div>
                  <ul className="fmea-bullets">
                    {(bullets(record.failureEffect).length ? bullets(record.failureEffect) : ['未填写']).map((b) => (
                      <li key={b}>{b}</li>
                    ))}
                  </ul>
                </div>
              </div>

              <div className="fmea-block ok">
                <h4>设计规避</h4>
                <ul className="fmea-bullets">
                  {(bullets(deriveDesignGuide(record), 4).length
                    ? bullets(deriveDesignGuide(record), 4)
                    : ['暂无设计规避建议']
                  ).map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>

              <div className="fmea-block">
                <h4>措施与验证</h4>
                <table className="fmea-table">
                  <thead>
                    <tr>
                      <th>建议措施</th>
                      <th>措施类型</th>
                      <th>验证状态</th>
                      <th>责任人</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td>
                        {record.action}
                        <FmeaImageCell value={record.actionImage} />
                      </td>
                      <td>{record.measureType || '—'}</td>
                      <td>{record.verificationStatus || '未验证'}</td>
                      <td>{record.owner || '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* 措施日期闭环：编号 / 类别 / 计划-实际-关闭 / 状态 / 验证方法与结果 */}
              {(record.actionNo ||
                record.actionCategory ||
                record.actionPlanDate ||
                record.actionDoneDate ||
                record.actionCloseDate ||
                record.actionStatus ||
                record.actionVerifyMethod ||
                record.actionVerifyResult) && (
                <div className="fmea-block">
                  <h4>措施闭环</h4>
                  <table className="fmea-table">
                    <tbody>
                      <tr>
                        <td className="row-label">措施编号</td>
                        <td>{record.actionNo || '—'}</td>
                        <td className="row-label">类别</td>
                        <td>{record.actionCategory || '—'}</td>
                        <td className="row-label">措施状态</td>
                        <td>
                          {record.actionStatus || '—'}
                          {isActionOverdue(record, today) && (
                            <span className="fmea-overdue-tag" style={{ marginLeft: 6 }}>
                              逾期
                            </span>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td className="row-label">计划完成</td>
                        <td>{record.actionPlanDate || '—'}</td>
                        <td className="row-label">实际完成</td>
                        <td>{record.actionDoneDate || '—'}</td>
                        <td className="row-label">关闭日期</td>
                        <td>{record.actionCloseDate || '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                  {record.actionVerifyMethod && (
                    <p>
                      <b>验证方法：</b>
                      {record.actionVerifyMethod}
                    </p>
                  )}
                  {record.actionVerifyResult && (
                    <p>
                      <b>验证结果：</b>
                      {record.actionVerifyResult}
                    </p>
                  )}
                </div>
              )}

              {/* 七步法管理要素：适用范围 / 族 / 关联项目 / 阶段 / 编制审核批准 / 复审 / 来源附件 */}
              {(() => {
                const meta: Array<[string, string]> = [
                  ['适用范围', record.scope],
                  ['产品/工艺族', record.family],
                  ['关联项目/型号/产线', record.linkedProject],
                  ['阶段', record.stage],
                  ['替代条目', record.supersededBy],
                  ['编制', record.preparedBy],
                  ['审核', record.reviewedBy],
                  ['批准', record.approvedBy],
                  ['批准日期', record.approvedAt],
                  ['下次复审日期', record.reviewDueAt],
                  ['来源', record.sourceRef],
                  ['附件', record.attachment],
                ];
                const shown = meta.filter(([, v]) => String(v || '').trim());
                if (!shown.length) return null;
                return (
                  <div className="fmea-block">
                    <h4>库管理信息</h4>
                    <table className="fmea-table">
                      <tbody>
                        {shown.map(([label, value]) => (
                          <tr key={label}>
                            <td className="row-label">{label}</td>
                            <td>{value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()}

              {record.remark && (
                <div className="fmea-block">
                  <h4>备注</h4>
                  <p>{record.remark}</p>
                </div>
              )}

              {record.citations.length > 0 && (
                <div className="fmea-block">
                  <h4>引用记录</h4>
                  <ul className="fmea-cites">
                    {record.citations
                      .slice()
                      .reverse()
                      .map((c, i) => (
                        <li key={`${c.projectId}-${c.at}-${i}`}>
                          <b>{c.projectName || '未命名项目'}</b>
                          <span>
                            {c.displayName || c.username || '—'} · {c.at ? c.at.replace('T', ' ').slice(0, 16) : '—'}
                            {c.version ? ` · 引用版本 ${c.version}` : ''}
                          </span>
                          {c.note ? <em className="fmea-cite-remark">说明：{c.note}</em> : null}
                        </li>
                      ))}
                  </ul>
                </div>
              )}

              {/* 复用关系（《FMEA 库建立策略》6.4）：引用来源 + 被复用，双向留痕 */}
              {(reuseLinks.length > 0 || reusedBy.length > 0) && (
                <div className="fmea-block fmea-reuse-block">
                  <h4>
                    复用关系
                    <span className="fmea-reuse-sum">
                      引用来源 {reuseLinks.length} 条 · 被复用 {reuseCounts[record.id] || 0} 次
                    </span>
                  </h4>
                  <div className="fmea-reuse-cols">
                    <div className="fmea-reuse-col">
                      <div className="fmea-reuse-col-head">引用来源</div>
                      {reuseLinks.length === 0 ? (
                        <p className="fmea-reuse-empty">本条目未登记复用来源</p>
                      ) : (
                        <ul className="fmea-cites fmea-reuse-list">
                          {reuseLinks.map((link, i) => {
                            const from = loaded.find((x) => x.rec.id === link.sourceId);
                            return (
                              <li key={link.id || `${link.sourceId}-${i}`}>
                                <span className="fmea-reuse-rel">{link.relationType || '引用'}</span>
                                <button
                                  type="button"
                                  className="fmea-reuse-jump"
                                  disabled={!from}
                                  title={from ? `查看 ${link.sourceId}` : '来源条目不存在或超出您的密级范围'}
                                  onClick={() => {
                                    if (!from) return;
                                    setSelectedPath(from.file.fullPath);
                                    setEditDraft(null);
                                    setEditIssues([]);
                                    clearUnsaved();
                                  }}
                                >
                                  {link.sourceId}
                                  {link.sourceVersion ? ` ${link.sourceVersion}` : ''}
                                </button>
                                <span>
                                  {link.createdBy || '—'} · {fmtTime(link.createdAt)}
                                </span>
                                {link.note ? <em className="fmea-cite-remark">说明：{link.note}</em> : null}
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                    <div className="fmea-reuse-col">
                      <div className="fmea-reuse-col-head">被复用（{reusedBy.length}）</div>
                      {reusedBy.length === 0 ? (
                        <p className="fmea-reuse-empty">暂无条目复用本条</p>
                      ) : (
                        <ul className="fmea-cites fmea-reuse-list">
                          {reusedBy.map((hit, i) => (
                            <li key={`${hit.record.id}-${hit.link.id || i}`}>
                              <button
                                type="button"
                                className="fmea-reuse-jump"
                                title={`查看 ${hit.record.id}`}
                                onClick={() => {
                                  const target = loaded.find((x) => x.rec.id === hit.record.id);
                                  if (!target) return;
                                  setSelectedPath(target.file.fullPath);
                                  setEditDraft(null);
                                  setEditIssues([]);
                                  clearUnsaved();
                                }}
                              >
                                {hit.record.id}
                              </button>
                              <span className="fmea-reuse-tag">
                                {hit.record.layer || '案例层'} · {hit.record.entryType || '案例'}
                              </span>
                              <span className="fmea-reuse-rel">{hit.link.relationType || '引用'}</span>
                              <span>{fmtTime(hit.link.createdAt)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 操作日志（《FMEA 库建立策略》9.5 审计日志）：倒序展示，默认最近 20 条 */}
              {(() => {
                const all = parseFmeaAudit(record.auditLog).slice().reverse();
                const hits = filterAudit(all, { action: auditAction, keyword: auditKeyword });
                const shown = auditShowAll ? hits : hits.slice(0, 20);
                return (
                  <div className="fmea-block fmea-audit-block">
                    <h4>
                      操作日志
                      <span className="fmea-audit-sum">
                        共 {all.length} 条{hits.length !== all.length ? ` · 命中 ${hits.length} 条` : ''}
                      </span>
                    </h4>
                    {all.length === 0 ? (
                      <p className="fmea-audit-empty">暂无操作日志（历史条目升级后开始记录）</p>
                    ) : (
                      <>
                        <div className="fmea-audit-toolbar">
                          <select
                            className="fmea-audit-action"
                            value={auditAction}
                            onChange={(e) => setAuditAction(e.target.value)}
                            title="按动作筛选"
                          >
                            <option value="all">全部动作</option>
                            {FMEA_AUDIT_ACTIONS.map((a) => (
                              <option key={a} value={a}>
                                {FMEA_AUDIT_ACTION_META[a].label}
                              </option>
                            ))}
                          </select>
                          <input
                            className="fmea-audit-keyword"
                            value={auditKeyword}
                            onChange={(e) => setAuditKeyword(e.target.value)}
                            placeholder="搜索操作人 / 字段 / 备注"
                          />
                          {auditKeyword && (
                            <button type="button" className="btn-link" onClick={() => setAuditKeyword('')}>
                              清空
                            </button>
                          )}
                        </div>
                        {hits.length === 0 ? (
                          <p className="fmea-audit-empty">没有符合条件的日志</p>
                        ) : (
                          <ul className="fmea-audit-list">
                            {shown.map((e, i) => {
                              const meta = auditActionMeta(e.action);
                              return (
                                <li key={e.id || `${e.at}-${i}`} className="fmea-audit-item">
                                  <span className="fmea-audit-time">{formatAuditTime(e.at)}</span>
                                  <span className="fmea-audit-by">{e.by || '—'}</span>
                                  <span className={`fmea-audit-chip ${meta.tone}`} title={`${meta.category}类操作`}>
                                    {meta.label}
                                  </span>
                                  {e.version && <span className="fmea-audit-ver">{e.version}</span>}
                                  {e.fieldLabel && (
                                    <details className="fmea-audit-diff">
                                      <summary>
                                        {e.fieldLabel}：{shortText(e.before || '空', 16)} → {shortText(e.after || '空', 16)}
                                      </summary>
                                      <div className="fmea-audit-diff-full">
                                        <span className="fmea-audit-before">{e.before || '空'}</span>
                                        <span className="fmea-audit-arrow">→</span>
                                        <span className="fmea-audit-after">{e.after || '空'}</span>
                                      </div>
                                    </details>
                                  )}
                                  {e.note && <span className="fmea-audit-note">「{shortText(e.note, 60)}」</span>}
                                </li>
                              );
                            })}
                          </ul>
                        )}
                        {hits.length > 20 && (
                          <button
                            type="button"
                            className="btn-link fmea-audit-more"
                            onClick={() => setAuditShowAll((v) => !v)}
                          >
                            {auditShowAll ? '收起，只看最近 20 条' : `展开全部（${hits.length} 条）`}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                );
              })()}

              {(() => {
                const sims = similarFmeaRecords(record, loaded.map((x) => x.rec), 4);
                if (sims.length === 0) return null;
                return (
                  <div className="fmea-block">
                    <h4>相似案例 <span className="fmea-similar-hint">按产品族 / 失效编码 / AP 级别排序</span></h4>
                    <div className="fmea-similar">
                      {sims.map(({ record: s, hits }) => {
                        const target = loaded.find((x) => x.rec.id === s.id);
                        return (
                          <button
                            key={s.id}
                            className="fmea-sim-item"
                            onClick={() => {
                              if (!target) return;
                              setSelectedPath(target.file.fullPath);
                              setEditDraft(null);
                              setEditIssues([]);
                              clearUnsaved();
                            }}
                          >
                            <div className="fmea-sim-head">
                              <span className={`fmea-risk ${riskClass(riskOf(s))}`}>{riskOf(s) || '未分级'}</span>
                              {s.apLevel && (
                                <span className={`fmea-ap ${s.apLevel}`} title={AP_META[s.apLevel as ApLevel]?.hint}>
                                  AP {s.apLevel}
                                </span>
                              )}
                              <span className="fmea-sim-id">{s.id}</span>
                            </div>
                            <div className="fmea-sim-mode">{shortText(s.failureMode, 44)}</div>
                            <div className="fmea-sim-hits">
                              {hits.slice(0, 3).map((h) => (
                                <span key={h} className="fmea-sim-hit-chip">{h}</span>
                              ))}
                              {hits.length > 3 && <span className="fmea-sim-more">+{hits.length - 3}</span>}
                            </div>
                            <div className="fmea-sim-meta">
                              {s.machine || '通用'} · {productMinorOf(s) || s.part || '未分类'}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {/* 状态转换面板 + 历史时间线 */}
              {(() => {
                const currentStatus = (record.status || 'draft') as FmeaStatus;
                const nextList = allowedNextStatuses(currentStatus);
                const now = new Date();
                const handleTransit = async (target: FmeaStatus, note?: string) => {
                  if (!canChangeStatus(record, actor, target)) {
                    showToast('当前角色无权执行该状态流转');
                    return;
                  }
                  // 作废必须先登记变更说明（《FMEA 库建立策略》7.3）：对话框确认后一并落盘
                  if (target === 'voided') {
                    setRejectDraft(null);
                    openChangeDialog('void');
                    return;
                  }
                  let base: FmeaRecord = record;
                  let transitNote = note;
                  if (target === 'published') {
                    // 两级签核：未完成「审核 + 批准」不允许发布（《FMEA 库建立策略》9.4）
                    if (!isSignoffComplete(record)) {
                      const st = signoffState(record);
                      setError('发布被拦截：请先在签核区完成「审核」与「批准」');
                      showToast(`发布需先完成两级签核（当前待办：${st.pending || '审核'}）`);
                      return;
                    }
                    // 发布前校验：缺项直接拦下并列出具体字段
                    const check = validateBeforePublish(record);
                    if (check.errors.length) {
                      setError(`发布前校验未通过：${check.errors.join('；')}`);
                      showToast(`发布前校验未通过（${check.errors.length} 项），已阻止发布`);
                      return;
                    }
                    if (check.warnings.length) {
                      transitNote = [note, `发布校验提示：${check.warnings.join('；')}`].filter(Boolean).join('；');
                    }
                    // 版本号：空或 V0.x 发布时自动升到 V1.0（V1.0 及以上保持不变）
                    base = { ...base, version: promoteFmeaVersion(record.version) };
                    // 复审日期为空且有 AP 时按复审矩阵（层级基础周期 × AP 覆盖，取较小值）自动推算
                    if (record.apLevel && !record.reviewDueAt) {
                      const due = suggestReviewDueAt(record.apLevel, record.layer, record.recordDate || today);
                      if (due) base = { ...base, reviewDueAt: due };
                    }
                    setError('');
                  }
                  const res = tryTransitStatus(currentStatus, target, user.displayName || user.username, transitNote);
                  if (!res.ok) {
                    showToast(`状态转换失败：${res.reason}`);
                    return;
                  }
                  const updated: FmeaRecord = {
                    ...base,
                    status: res.newStatus,
                    statusHistory: [...(base.statusHistory || []), res.entry],
                    // 审计日志：单条流转同样留痕（含备注与当时版本）
                    auditLog: appendAudit(
                      base,
                      auditEntryFromStatus(
                        currentStatus,
                        res.newStatus,
                        operatorName,
                        res.entry.at,
                        res.entry.note,
                        recordVersion(base),
                      ),
                    ),
                    updatedAt: now.toISOString(),
                    updatedBy: user.username,
                  };
                  try {
                    const saveRes = await api.fmea.write({
                      record: updated,
                      fileName: record.id + '.parquet',
                      overwrite: true,
                    });
                    if (saveRes.ok) {
                      showToast(`已转为「${FMEA_STATUS_META[res.newStatus].label}」`);
                      patchCache(selected!.file.fullPath, updated);
                      await refresh();
                    } else {
                      showToast(`保存失败：${saveRes.message || ''}`);
                    }
                  } catch (e) {
                    showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`);
                  }
                };
                // 转换按钮上的简短描述（8 态全覆盖）
                const nextActionLabel: Record<FmeaStatus, string> = {
                  draft:     '打回草稿',
                  review:    '提交评审',
                  published: '发布',
                  applied:   '标记应用',
                  reviewDue: '待复审',
                  revised:   '标记修订',
                  voided:    '作废',
                  archived:  '归档',
                };
                return (
                  <div className="fmea-block">
                    <h4>
                      状态流转
                      <span className="fmea-status-chain">
                        {(['draft', 'review', 'published', 'applied', 'reviewDue', 'revised'] as FmeaStatus[]).map(
                          (s, i) => (
                            <span key={s}>
                              {i > 0 && <span className="fmea-arrow">→</span>}
                              <span className={`fmea-status-chip sm fmea-status-${s}`}>
                                {FMEA_STATUS_META[s].label}
                              </span>
                            </span>
                          ),
                        )}
                        <span className="fmea-arrow">→</span>
                        <span className={`fmea-status-chip sm fmea-status-voided`}>作废 / 归档</span>
                      </span>
                    </h4>

                    {/* 转换按钮 */}
                    <div className="fmea-transit-row">
                      <span className="fmea-transit-current">
                        当前：<span className={`fmea-status-chip fmea-status-${currentStatus}`}>{statusMeta(currentStatus).label}</span>
                      </span>
                      {nextList.map((ns) => {
                        const permitted = canChangeStatus(record, actor, ns);
                        // 发布需先完成「审核 + 批准」两级签核：按钮置灰并说明原因
                        const needSignoff = ns === 'published' && !isSignoffComplete(record);
                        return (
                          <button
                            key={ns}
                            type="button"
                            className={`btn-ghost sm fmea-transit-btn to-${ns}`}
                            onClick={() => handleTransit(ns)}
                            disabled={!permitted || needSignoff}
                            title={
                              needSignoff
                                ? '发布需先完成「审核」与「批准」两级签核'
                                : permitted
                                  ? `${FMEA_STATUS_META[currentStatus].label} → ${FMEA_STATUS_META[ns].label}`
                                  : `当前角色（${FMEA_ROLE_META[resolveFmeaRole(actor)].label}）无权把记录转为「${FMEA_STATUS_META[ns].label}」`
                            }
                          >
                            {nextActionLabel[ns as FmeaStatus] || FMEA_STATUS_META[ns].label}
                          </button>
                        );
                      })}
                    </div>

                    {/* 审核 / 批准两级签核：评审中才出现，按顺序签署，批准即发布 */}
                    {currentStatus === 'review' &&
                      (() => {
                        const st = signoffState(record);
                        const step = st.pending;
                        const perm = step
                          ? canSignoff(record, actor, step, st.review?.by)
                          : { ok: false, reason: '' };
                        return (
                          <div className="fmea-signoff">
                            <div className="fmea-signoff-steps">
                              <span
                                className={`fmea-signoff-step ${st.review ? 'done' : step === '审核' ? 'todo' : ''}`}
                                title={st.review?.signature || ''}
                              >
                                ① 审核
                                {st.review
                                  ? `：${st.review.byDisplay} · ${formatSavedAt(st.review.at)}`
                                  : step === '审核'
                                    ? '：待办'
                                    : ''}
                              </span>
                              <span className="fmea-arrow">→</span>
                              <span
                                className={`fmea-signoff-step ${st.approve ? 'done' : step === '批准' ? 'todo' : ''}`}
                                title={st.approve?.signature || ''}
                              >
                                ② 批准
                                {st.approve
                                  ? `：${st.approve.byDisplay} · ${formatSavedAt(st.approve.at)}`
                                  : step === '批准'
                                    ? '：待办'
                                    : ''}
                              </span>
                              {st.review?.opinion && (
                                <span className="fmea-signoff-op">审核意见：{st.review.opinion}</span>
                              )}
                              {st.approve?.opinion && (
                                <span className="fmea-signoff-op">批准意见：{st.approve.opinion}</span>
                              )}
                            </div>
                            {step ? (
                              <div className="fmea-signoff-row">
                                <input
                                  className="fmea-cite-note"
                                  value={signoffOpinion}
                                  onChange={(e) => setSignoffOpinion(e.target.value)}
                                  placeholder={`${step}意见（可空）`}
                                  maxLength={200}
                                  disabled={saving}
                                />
                                <button
                                  type="button"
                                  className="btn-primary sm"
                                  onClick={() => doSignoff(step)}
                                  disabled={saving || !perm.ok}
                                  title={perm.ok ? '' : perm.reason}
                                >
                                  {step === '审核' ? '审核通过' : '批准并发布'}
                                </button>
                                {!perm.ok && <span className="fmea-signoff-hint">{perm.reason}</span>}
                                {perm.ok && user.role === 'admin' && (
                                  <span className="fmea-signoff-hint">管理员代签</span>
                                )}
                              </div>
                            ) : (
                              <div className="fmea-signoff-hint">
                                两级签核已完成，记录已发布；如需修改请走变更单。
                              </div>
                            )}
                          </div>
                        );
                      })()}

                    {/* 状态历史时间线（倒序，最新在上） */}
                    {record.statusHistory && record.statusHistory.length > 0 && (
                      <div className="fmea-status-history">
                        <ul>
                          {[...record.statusHistory].reverse().map((h, idx) => (
                            <li key={`${h.at}-${idx}`} className="fmea-status-h-item">
                              <span className={`fmea-status-dot fmea-status-${h.to}`}></span>
                              <span className="fmea-status-desc">
                                <span className={`fmea-status-chip sm fmea-status-${h.from}`}>{FMEA_STATUS_META[h.from]?.label || h.from}</span>
                                <span className="fmea-arrow">→</span>
                                <span className={`fmea-status-chip sm fmea-status-${h.to}`}>{FMEA_STATUS_META[h.to]?.label || h.to}</span>
                              </span>
                              <span className="fmea-status-by">{h.by}</span>
                              {h.note && <span className="fmea-status-note">「{h.note}」</span>}
                              <span className="fmea-status-at">{h.at?.replace('T', ' ').slice(0, 19)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* 变更单：《FMEA 库建立策略》7.3 变更申请 → 评审 → 批准 → 生效 → 留痕 */}
              {(() => {
                const changes = record.changes || [];
                const pending = pendingChangeCount(changes);
                return (
                  <div className="fmea-block fmea-change-block">
                    <h4>
                      变更单
                      <span className="fmea-change-sum">
                        共 {changes.length} 条{pending > 0 ? ` · 待批 ${pending} 条` : ''}
                      </span>
                      {canRequestChange(record, actor) && (
                        <button
                          type="button"
                          className="btn-ghost sm fmea-change-new"
                          onClick={() => openChangeDialog('manual')}
                          disabled={saving}
                          title="登记一条变更申请（不改变记录内容）"
                        >
                          发起变更单
                        </button>
                      )}
                    </h4>
                    {changes.length === 0 ? (
                      <p className="fmea-change-empty">
                        暂无变更单。已发布条目的内容修改保存时会自动挂变更单；引用 / 替代关系调整可手工发起。
                      </p>
                    ) : (
                      <ul className="fmea-change-list">
                        {changes
                          .map((c, i) => ({ c, i }))
                          .reverse()
                          .map(({ c, i }) => (
                            <li key={`${c.id}-${i}`} className="fmea-change-item">
                              <div className="fmea-change-head">
                                <span className="fmea-change-no">{c.changeNo}</span>
                                <span className="fmea-change-type">
                                  {FMEA_CHANGE_TYPE_META[c.type as FmeaChangeType]?.label || c.type}
                                </span>
                                <span
                                  className={`fmea-change-status s-${c.status}`}
                                  title={FMEA_CHANGE_STATUS_META[c.status]?.hint || ''}
                                >
                                  {c.status}
                                </span>
                                <span className="fmea-change-ver">
                                  {c.versionFrom || '—'} → {c.versionTo || '—'}
                                </span>
                                <span className="fmea-change-time">
                                  申请 {c.requestedBy || '—'} · {fmtTime(c.requestedAt)}
                                </span>
                              </div>
                              <div className="fmea-change-body">
                                <div>
                                  <b>说明：</b>
                                  {c.summary || '—'}
                                </div>
                                <div>
                                  <b>影响范围：</b>
                                  {c.impact || '—'}
                                </div>
                                {(c.reviewedBy || c.approvedBy || c.effectiveAt || c.note) && (
                                  <div className="fmea-change-audit">
                                    {c.reviewedBy && (
                                      <span>
                                        评审 / 驳回：{c.reviewedBy} · {fmtTime(c.reviewedAt)}
                                      </span>
                                    )}
                                    {c.approvedBy && (
                                      <span>
                                        批准：{c.approvedBy} · {fmtTime(c.approvedAt)}
                                      </span>
                                    )}
                                    {c.effectiveAt && <span>生效：{fmtTime(c.effectiveAt)}</span>}
                                    {c.note && <span>意见：{c.note}</span>}
                                  </div>
                                )}
                              </div>
                              {c.fieldDiffs.length > 0 && (
                                <details className="fmea-change-diffs">
                                  <summary>字段差异 {c.fieldDiffs.length} 项（原值 → 新值）</summary>
                                  <table className="fmea-table">
                                    <thead>
                                      <tr>
                                        <th>字段</th>
                                        <th>原值</th>
                                        <th>新值</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {c.fieldDiffs.map((d) => (
                                        <tr key={d.key}>
                                          <td className="row-label">{d.label}</td>
                                          <td className="fmea-diff-before">{d.before}</td>
                                          <td className="fmea-diff-after">{d.after}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </details>
                              )}
                              {(c.status === '草稿' ||
                                c.status === '已驳回' ||
                                c.status === '审批中' ||
                                c.status === '已批准') && (
                                <div className="fmea-change-actions">
                                  {(c.status === '草稿' || c.status === '已驳回') && (
                                    <button
                                      type="button"
                                      className="btn-ghost sm"
                                      disabled={saving || !canSubmitChange(c, actor)}
                                      onClick={() => void runChangeAction(i, 'submit')}
                                      title="提交审批：草稿 / 已驳回 → 审批中"
                                    >
                                      提交审批
                                    </button>
                                  )}
                                  {c.status === '审批中' && canDecideChange(c, actor) && (
                                    <button
                                      type="button"
                                      className="btn-ghost sm"
                                      disabled={saving}
                                      onClick={() => void runChangeAction(i, 'approve')}
                                      title="批准：审批中 → 已批准"
                                    >
                                      批准
                                    </button>
                                  )}
                                  {c.status === '审批中' && canRejectChange(c, actor) && (
                                    <button
                                      type="button"
                                      className="btn-link danger sm"
                                      disabled={saving}
                                      onClick={() => setRejectDraft({ index: i, reason: '' })}
                                      title="驳回：审批中 → 已驳回（需填写原因）"
                                    >
                                      驳回
                                    </button>
                                  )}
                                  {c.status === '已批准' && canDecideChange(c, actor) && (
                                    <button
                                      type="button"
                                      className="btn-primary sm"
                                      disabled={saving}
                                      onClick={() => void runChangeAction(i, 'effect')}
                                      title="生效：已批准 → 已生效"
                                    >
                                      生效
                                    </button>
                                  )}
                                </div>
                              )}
                              {rejectDraft?.index === i && (
                                <div className="fmea-change-reject">
                                  <input
                                    value={rejectDraft.reason}
                                    onChange={(e) => setRejectDraft({ index: i, reason: e.target.value })}
                                    placeholder="驳回原因（必填）"
                                    maxLength={200}
                                  />
                                  <button
                                    type="button"
                                    className="btn-ghost sm"
                                    disabled={saving || !rejectDraft.reason.trim()}
                                    onClick={() => void runChangeAction(i, 'reject', rejectDraft.reason)}
                                  >
                                    确认驳回
                                  </button>
                                  <button
                                    type="button"
                                    className="btn-link sm"
                                    onClick={() => setRejectDraft(null)}
                                  >
                                    取消
                                  </button>
                                </div>
                              )}
                            </li>
                          ))}
                      </ul>
                    )}
                  </div>
                );
              })()}

              <div className="fmea-detail-foot">
                <span>来源：{record.sourceSheet || '手工录入'}</span>
                <span>录入：{record.createdByDisplay || record.createdBy || '—'}</span>
                <span>版本：{recordVersion(record)}（第 {record.revision} 次修订）</span>
                <span>更新：{record.updatedAt ? record.updatedAt.replace('T', ' ').slice(0, 19) : '—'}</span>
                {record.useCount > 0 && <span>历史取用 {record.useCount} 次</span>}
              </div>
            </>
          )}

          {record && editDraft && (
            <div className="fmea-edit">
              <div className="fmea-edit-head">
                <h3>修改 {record.id}</h3>
                <span className="small muted">保存后覆盖原卡片并升版，编号不变</span>
                <span className="small muted">
                  密级：您当前为「{resolveClearance(actor)}」，只能设置不高于该等级的密级
                </span>
              </div>
              <div className="fmea-form-grid">
                {FMEA_FIELDS.map((f) => {
                  const rawVal = editDraft![f.key];
                  const val = String(rawVal ?? '');
                  // 密级只能选到不高于自身 clearance 的等级（《FMEA 库建立策略》第 9 章）
                  const opts =
                    f.key === 'confidentiality'
                      ? FMEA_CLEARANCES.filter((l) => canSetConfidentiality(l, actor))
                      : f.options;
                  const isCustom = !!(f.allowCustom && opts && !opts.includes(val) && val);
                  return (
                    <label className={f.multiline ? 'field full' : 'field'} key={f.key}>
                      <span className="mat-field-label">
                        <span className="mat-field-name">{f.label}</span>
                        <span className="mat-field-unit">{f.hint || '\u00A0'}</span>
                      </span>
                      {opts ? (
                        <>
                          <select
                            value={isCustom ? (opts ? opts[opts.length - 1] : '') : val}
                            onChange={(e) => {
                              markUnsaved();
                              const sel = e.target.value;
                              setEditDraft((prev) => {
                                if (!prev) return prev;
                                if (f.allowCustom && opts && sel === '自定义') {
                                  return { ...prev, [f.key]: isCustom ? val : '' };
                                }
                                return { ...prev, [f.key]: sel };
                              });
                            }}
                          >
                            <option value="">未填写</option>
                            {opts.map((opt) => (
                              <option key={opt} value={opt}>
                                {opt}
                              </option>
                            ))}
                          </select>
                          {f.allowCustom && (isCustom || !val) && (
                            <input
                              className="mat-custom-input"
                              placeholder={f.hint ? `自定义：${f.hint}` : '自定义值'}
                              value={isCustom ? val : ''}
                              onChange={(e) => {
                                markUnsaved();
                                setEditDraft((prev) =>
                                  prev ? { ...prev, [f.key]: e.target.value } : prev,
                                );
                              }}
                            />
                          )}
                        </>
                      ) : f.multiline ? (
                        <textarea
                          rows={3}
                          value={val}
                          onChange={(e) => {
                            markUnsaved();
                            setEditDraft((prev) =>
                              prev ? { ...prev, [f.key]: e.target.value } : prev,
                            );
                          }}
                        />
                      ) : (
                        <input
                          value={val}
                          onChange={(e) => {
                            markUnsaved();
                            setEditDraft((prev) =>
                              prev ? { ...prev, [f.key]: e.target.value } : prev,
                            );
                          }}
                        />
                      )}
                    </label>
                  );
                })}
                {FMEA_IMAGE_FIELDS.map((f) => (
                  <div className="field image" key={f.key}>
                    <FmeaImageInput
                      label={f.label}
                      value={String(editDraft![f.key] ?? '')}
                      onChange={(v) => {
                        markUnsaved();
                        setEditDraft((prev) => (prev ? { ...prev, [f.key]: v } : prev));
                      }}
                      placeholder="导入或 Ctrl+V 粘贴"
                    />
                  </div>
                ))}
              </div>
              {editIssues.length > 0 && (
                <div className="mat-edit-issues">
                  {editIssues.map((m) => (
                    <div key={m}>· {m}</div>
                  ))}
                </div>
              )}
              <div className="mat-edit-actions">
                <button className="btn-primary sm" onClick={saveEdit} disabled={saving}>
                  {saving ? '保存中…' : '保存修改'}
                </button>
                <button
                  className="btn-ghost sm"
                  onClick={() => {
                    setEditDraft(null);
                    setEditIssues([]);
                    clearUnsaved();
                  }}
                  disabled={saving}
                >
                  取消
                </button>
              </div>
            </div>
          )}
          </>
          )}
        </div>
      </div>

      {/* 词表归并预览确认弹窗（树视图 / 工作表视图共用） */}
      {mergePreview && (
        <div className="fmea-modal-mask" onClick={() => setMergePreview(null)}>
          <div className="fmea-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fmea-modal-head">
              <h4>词表归并预览 · {mergePreview.label}</h4>
              <button className="btn-link sm" onClick={() => setMergePreview(null)}>
                关闭
              </button>
            </div>
            <p className="fmea-modal-tip">
              共 {mergePreview.recs.length} 条，识别出 <b>{mergePreview.items.length}</b> 条可归并，已选{' '}
              <b>{mergePreview.items.filter((it) => it.selected).length}</b> 条
              {mergePreview.unmatched > 0 && `；${mergePreview.unmatched} 条无法匹配标准词（保留原值）`}
              。原始描述不会被改写。
            </p>
            {mergePreview.items.length > 0 && (
              <div className="fmea-merge-actions">
                <label className="fmea-merge-selectall">
                  <input
                    type="checkbox"
                    checked={mergePreview.items.every((it) => it.selected)}
                    onChange={(e) => setAllMergeSelected(e.target.checked)}
                  />
                  全选
                </label>
                <button className="btn-link sm" onClick={() => setAllMergeSelected(false)}>
                  全不选
                </button>
                <span className="fmea-merge-hint">未勾选的变更不会写入</span>
              </div>
            )}
            {mergePreview.items.length === 0 ? (
              <p className="fmea-modal-empty">没有需要归并的主词，全部条目已是标准词或无法匹配。</p>
            ) : (
              <div className="fmea-merge-list">
                {mergePreview.items.slice(0, 200).map((it) => (
                  <div
                    key={it.id}
                    className={`fmea-merge-row${it.selected ? '' : ' off'}`}
                    onClick={() => toggleMergeItem(it.id)}
                  >
                    <div className="fmea-merge-id">
                      <input
                        type="checkbox"
                        checked={it.selected}
                        onChange={() => toggleMergeItem(it.id)}
                        onClick={(e) => e.stopPropagation()}
                      />
                      {it.id}
                      <span className="fmea-merge-part">{it.part}</span>
                    </div>
                    {it.mode && (
                      <div className="fmea-merge-field">
                        <i>模式</i>
                        <span className="from">{it.mode.from}</span>
                        <span className="arrow">→</span>
                        <b className="to">{it.mode.to}</b>
                      </div>
                    )}
                    {it.cause && (
                      <div className="fmea-merge-field">
                        <i>原因</i>
                        <span className="from">{it.cause.from}</span>
                        <span className="arrow">→</span>
                        <b className="to">{it.cause.to}</b>
                      </div>
                    )}
                    {it.effect && (
                      <div className="fmea-merge-field">
                        <i>后果</i>
                        <span className="from">{it.effect.from}</span>
                        <span className="arrow">→</span>
                        <b className="to">{it.effect.to}</b>
                      </div>
                    )}
                  </div>
                ))}
                {mergePreview.items.length > 200 && (
                  <p className="fmea-modal-empty">仅显示前 200 条，确认后仍会归并全部条目。</p>
                )}
              </div>
            )}
            <div className="fmea-modal-foot">
              <button className="btn-ghost sm" onClick={() => setMergePreview(null)}>
                取消
              </button>
              <button
                className="btn-primary sm"
                disabled={mergePreview.items.every((it) => !it.selected) || wsBusy}
                onClick={() => void confirmMergeSelection()}
              >
                确认归并（{mergePreview.items.filter((it) => it.selected).length}）
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 变更单对话框：手工发起 / 已发布条目强制变更单 / 作废说明 */}
      {changeDialog && (
        <div className="fmea-modal-mask" onClick={() => setChangeDialog(null)}>
          <div className="fmea-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fmea-modal-head">
              <h4>
                {changeDialog.mode === 'edit'
                  ? '已发布条目变更单'
                  : changeDialog.mode === 'void'
                    ? '作废变更说明'
                    : '发起变更单'}
                {record ? ` · ${record.id}` : ''}
              </h4>
              <button className="btn-link sm" onClick={() => setChangeDialog(null)}>
                关闭
              </button>
            </div>
            <p className="fmea-modal-tip">
              {changeDialog.mode === 'edit'
                ? '该条目已发布，内容修改必须登记变更单：确认后先保存升版记录，再写入变更单留痕（取消则不保存任何内容）。'
                : changeDialog.mode === 'void'
                  ? '作废前需说明原因与影响范围；作废后条目进入终态并归档，替代条目可在库管理信息中登记。'
                  : '变更单只登记申请，不改变记录内容；提交审批 → 批准 → 生效后全程留痕。'}
            </p>
            <div className="fmea-change-form">
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">变更类型</span>
                  <span className="mat-field-unit">
                    {FMEA_CHANGE_TYPE_META[(changeDialog.mode === 'void' ? '作废' : changeDialog.type) as FmeaChangeType]
                      ?.trigger || '\u00A0'}
                  </span>
                </span>
                <select
                  value={changeDialog.type}
                  onChange={(e) => setChangeDialog({ ...changeDialog, type: e.target.value, error: '' })}
                  disabled={changeDialog.mode === 'void'}
                >
                  {(changeDialog.mode === 'void' ? ['作废'] : (FMEA_CHANGE_TYPES as string[])).map((t) => (
                    <option key={t} value={t}>
                      {FMEA_CHANGE_TYPE_META[t as FmeaChangeType]?.label || t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field full">
                <span className="mat-field-label">
                  <span className="mat-field-name">变更说明（必填）</span>
                  <span className="mat-field-unit">为什么改、改了什么</span>
                </span>
                <textarea
                  rows={2}
                  value={changeDialog.summary}
                  onChange={(e) => setChangeDialog({ ...changeDialog, summary: e.target.value, error: '' })}
                  placeholder="如：现场反馈卡扣开裂，回写失效数据并调整根部壁厚"
                  maxLength={300}
                />
              </label>
              <label className="field full">
                <span className="mat-field-label">
                  <span className="mat-field-name">影响范围（必填）</span>
                  <span className="mat-field-unit">涉及哪些产品 / 项目 / 条目</span>
                </span>
                <textarea
                  rows={2}
                  value={changeDialog.impact}
                  onChange={(e) => setChangeDialog({ ...changeDialog, impact: e.target.value, error: '' })}
                  placeholder="如：A 族全部空滤器上壳体条目，CT110 / CT120 两个在研项目"
                  maxLength={300}
                />
              </label>
              {changeDialog.mode === 'edit' && canDecideChange(null, actor) && (
                <label className="fmea-change-approve">
                  <input
                    type="checkbox"
                    checked={changeDialog.autoApprove}
                    onChange={(e) => setChangeDialog({ ...changeDialog, autoApprove: e.target.checked })}
                  />
                  同时批准生效（默认勾选；不勾选则变更单停在「审批中」，等待批准）
                </label>
              )}
              {changeDialog.mode === 'edit' && changeDialog.diffs.length > 0 && (
                <details className="fmea-change-diffs" open>
                  <summary>字段差异 {changeDialog.diffs.length} 项（原值 → 新值）</summary>
                  <table className="fmea-table">
                    <thead>
                      <tr>
                        <th>字段</th>
                        <th>原值</th>
                        <th>新值</th>
                      </tr>
                    </thead>
                    <tbody>
                      {changeDialog.diffs.slice(0, 50).map((d) => (
                        <tr key={d.key}>
                          <td className="row-label">{d.label}</td>
                          <td className="fmea-diff-before">{d.before}</td>
                          <td className="fmea-diff-after">{d.after}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}
              {changeDialog.error && <div className="login-error">{changeDialog.error}</div>}
            </div>
            <div className="fmea-modal-foot">
              <button className="btn-ghost sm" onClick={() => setChangeDialog(null)} disabled={saving}>
                取消
              </button>
              <button className="btn-primary sm" onClick={() => void confirmChangeDialog()} disabled={saving}>
                {changeDialog.mode === 'edit' ? '确认并保存' : changeDialog.mode === 'void' ? '确认作废' : '保存草稿'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 从此条目派生：家族层 / 模板骨架 → 项目层 / 案例层（《FMEA 库建立策略》6.4） */}
      {reuseDialog && (
        <div className="fmea-modal-mask" onClick={() => !reusing && setReuseDialog(null)}>
          <div className="fmea-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fmea-modal-head">
              <h4>从此条目派生 · {reuseDialog.source.id}</h4>
              <button className="btn-link sm" onClick={() => setReuseDialog(null)} disabled={reusing}>
                关闭
              </button>
            </div>
            <p className="fmea-modal-tip">
              复制来源（{reuseDialog.source.layer || '案例层'} · {reuseDialog.source.entryType || '案例'} ·{' '}
              {recordVersion(reuseDialog.source)}）的失效链、评分与措施骨架，生成一条草稿（V0.1）；
              执行类字段（实际措施 / 完成 / 关闭 / 验证结果）清空，并登记一条复用关系留痕。
            </p>
            <div className="fmea-change-form">
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">目标层级</span>
                  <span className="mat-field-unit">家族层骨架只用不写，派生到项目层 / 案例层</span>
                </span>
                <select
                  value={reuseDialog.layer}
                  onChange={(e) =>
                    setReuseDialog({ ...reuseDialog, layer: e.target.value as FmeaLayer, error: '' })
                  }
                >
                  {FMEA_REUSE_TARGET_LAYERS.map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">目标条目类型</span>
                  <span className="mat-field-unit">默认沿用来源类型</span>
                </span>
                <select
                  value={reuseDialog.entryType}
                  onChange={(e) =>
                    setReuseDialog({ ...reuseDialog, entryType: e.target.value as FmeaEntryType, error: '' })
                  }
                >
                  {FMEA_ENTRY_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">复用关系</span>
                  <span className="mat-field-unit">{relationHint(reuseDialog.relationType) || '\u00A0'}</span>
                </span>
                <select
                  value={reuseDialog.relationType}
                  onChange={(e) => setReuseDialog({ ...reuseDialog, relationType: e.target.value, error: '' })}
                >
                  {FMEA_REUSE_RELATION_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {FMEA_REUSE_RELATION_META[t].label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">关联项目/型号</span>
                  <span className="mat-field-unit">默认沿用来源</span>
                </span>
                <input
                  value={reuseDialog.linkedProject}
                  onChange={(e) => setReuseDialog({ ...reuseDialog, linkedProject: e.target.value, error: '' })}
                  placeholder="如 CT110 项目"
                  maxLength={80}
                />
              </label>
              <label className="field">
                <span className="mat-field-label">
                  <span className="mat-field-name">密级</span>
                  <span className="mat-field-unit">不得高于您的密级（{resolveClearance(actor)}）</span>
                </span>
                <select
                  value={reuseDialog.confidentiality}
                  onChange={(e) =>
                    setReuseDialog({
                      ...reuseDialog,
                      confidentiality: e.target.value as FmeaConfidentiality,
                      error: '',
                    })
                  }
                >
                  {FMEA_CLEARANCES.filter((l) => canSetConfidentiality(l, actor)).map((l) => (
                    <option key={l} value={l}>
                      {l}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field full">
                <span className="mat-field-label">
                  <span className="mat-field-name">复用说明（可空）</span>
                  <span className="mat-field-unit">本地化了什么 / 为什么这样改</span>
                </span>
                <textarea
                  rows={2}
                  value={reuseDialog.note}
                  onChange={(e) => setReuseDialog({ ...reuseDialog, note: e.target.value, error: '' })}
                  placeholder="如：CT110 上壳体沿用 A 族骨架，壁厚与卡扣按本项目调整"
                  maxLength={300}
                />
              </label>
              {reuseDialog.error && <div className="login-error">{reuseDialog.error}</div>}
            </div>
            <div className="fmea-modal-foot">
              <button className="btn-ghost sm" onClick={() => setReuseDialog(null)} disabled={reusing}>
                取消
              </button>
              <button className="btn-primary sm" onClick={() => void confirmReuse()} disabled={reusing}>
                {reusing ? '生成中…' : '生成派生条目'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 从模板新建：选择基础层 / 模板条目后打开派生对话框 */}
      {templatePicker && (
        <div className="fmea-modal-mask" onClick={() => setTemplatePicker(null)}>
          <div className="fmea-modal" onClick={(e) => e.stopPropagation()}>
            <div className="fmea-modal-head">
              <h4>从模板新建</h4>
              <button className="btn-link sm" onClick={() => setTemplatePicker(null)}>
                关闭
              </button>
            </div>
            <p className="fmea-modal-tip">
              列出基础层与模板类条目（仅显示您可见的）。选择后按「引用」关系派生一条案例层草稿，
              模板本身不会被改写；如需改写骨架请用「改编」关系。
            </p>
            <div className="fmea-merge-actions">
              <input
                className="fmea-audit-keyword"
                value={templatePicker.keyword}
                onChange={(e) => setTemplatePicker({ keyword: e.target.value })}
                placeholder="按编号 / 部件 / 失效模式 / 族过滤"
              />
              <span className="fmea-merge-hint">共 {templateCandidates.length} 条</span>
            </div>
            {templateCandidates.length === 0 ? (
              <p className="fmea-modal-empty">
                没有可套用的模板。可把家族层条目整理为「模板」类，或先维护基础层条目。
              </p>
            ) : (
              <div className="fmea-merge-list">
                {templateCandidates.slice(0, 200).map((tpl) => (
                  <div
                    key={tpl.id}
                    className="fmea-merge-row"
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      setTemplatePicker(null);
                      openReuseDialog(tpl, '引用', '案例层');
                    }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      setTemplatePicker(null);
                      openReuseDialog(tpl, '引用', '案例层');
                    }}
                  >
                    <div className="fmea-merge-id">
                      {tpl.id}
                      <span className="fmea-merge-part">
                        {tpl.layer || '案例层'} · {tpl.entryType || '案例'} · {recordVersion(tpl)}
                      </span>
                    </div>
                    <div className="fmea-merge-field">
                      <i>失效模式</i>
                      <span className="from">{shortText(tpl.failureMode, 40)}</span>
                    </div>
                    <div className="fmea-merge-field">
                      <i>说明</i>
                      <span>{shortText(tpl.scope || tpl.family || tpl.part, 40) || '—'}</span>
                    </div>
                  </div>
                ))}
                {templateCandidates.length > 200 && (
                  <p className="fmea-modal-empty">仅显示前 200 条，请用关键字缩小范围。</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 旧版本只读归档：历史版本快照预览（只读，不允许编辑/流转） */}
      {versionPreview && (
        <div className="exec-log-overlay" onClick={() => setVersionPreview(null)}>
          <div className="exec-log-dialog fmea-version-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="exec-log-head">
              <b>
                历史版本 · {versionPreview.entry.version || `r${versionPreview.entry.revision}`}
                <span className="fmea-version-meta">
                  {versionPreview.record.id} · 修订 {versionPreview.entry.revision} · 归档于{' '}
                  {formatSavedAt(versionPreview.entry.savedAt)} · 只读
                </span>
              </b>
              <div className="exec-bar-actions">
                <button
                  type="button"
                  className="btn-ghost sm"
                  onClick={() =>
                    beginExport('历史版本', [versionPreview.record], async (meta) =>
                      downloadCsvBlob(
                        withExportWatermark(fmeaRecordToCsv(versionPreview.record), meta),
                        fmeaCsvFileName(versionPreview.record),
                      ),
                    )
                  }
                >
                  导出该版本 CSV
                </button>
                <button type="button" className="btn-ghost sm" onClick={() => setVersionPreview(null)}>
                  关闭
                </button>
              </div>
            </div>
            <div className="fmea-version-body">
              <table className="ts-list">
                <tbody>
                  {(
                    [
                      [
                        '状态 / 层级',
                        `${statusMeta(versionPreview.record.status).label} · ${versionPreview.record.layer || '案例层'} · ${versionPreview.record.entryType || '案例'}`,
                      ],
                      ['失效模式', versionPreview.record.failureMode],
                      ['失效后果', versionPreview.record.failureEffect],
                      ['失效起因', versionPreview.record.failureCause],
                      ['预防控制', versionPreview.record.preventionControl],
                      ['探测控制', versionPreview.record.detectionControl],
                      [
                        'S / O / D · AP',
                        `${versionPreview.record.severity || '—'} / ${versionPreview.record.occurrence || '—'} / ${versionPreview.record.detection || '—'} · ${versionPreview.record.apLevel || '—'}`,
                      ],
                      ['建议的措施', versionPreview.record.action],
                      [
                        '责任人 / 计划完成',
                        `${versionPreview.record.owner || '—'} · ${versionPreview.record.actionPlanDate || '—'}`,
                      ],
                      ['下次复审', versionPreview.record.reviewDueAt || '—'],
                      [
                        '最后更新',
                        `${versionPreview.record.updatedBy || versionPreview.record.createdBy || '—'} · ${formatSavedAt(versionPreview.record.updatedAt)}`,
                      ],
                    ] as Array<[string, string]>
                  ).map(([label, value]) => (
                    <tr key={label}>
                      <th className="fvv-label">{label}</th>
                      <td className="fvv-value">{value || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast show">{toast}</div>}
    </div>
  );
}

/**
 * 升版保存（保留引用记录与创建信息），单独抽出便于失败时提示。
 * revision +1，语义版本次版本 +1（V1.0→V1.1；V0.1→V0.2）。
 * 注意：覆盖保存，旧版本文件不单独留存，属于后续变更单 / 审计项。
 */
function buildFmeaRecordSafe(draft: FmeaDraft, previous: FmeaRecord, user: CtrUser): FmeaRecord {
  const baseVersion = normalizeFmeaVersion(draft.version) || recordVersion(previous);
  return {
    ...previous,
    ...draft,
    version: bumpFmeaVersion(baseVersion, 'minor'),
    updatedAt: new Date().toISOString(),
    updatedBy: user.username,
    revision: previous.revision + 1,
  };
}
