/** 与主进程通信的受控接口（由 electron/preload.cjs 注入） */

import type { ProductStore } from './product/types';
import type { CalibrationRecord } from './ai/calibration/types';
import type { FmeaClearance, FmeaRole } from './report/fmeaPermissions';
import type { FmeaNoticeItem } from './report/fmeaNotice';
import type { FmeaExportLog } from './report/fmeaExport';
import type { CaeMember, CaeTask } from './caeWork/types';
import type { JobRole } from './roles';

export interface CtrUser {
  id: string;
  username: string;
  displayName: string;
  role: 'admin' | 'engineer';
  /** 岗位角色（注册时选择），缺省按旧账号规则推导 */
  jobRole?: JobRole;
  /** 账号已暂停（无法登录，仅 CAE室主任 可暂停/启用） */
  suspended?: boolean;
  /** FMEA 库角色（缺省由账号角色推导：管理员→库管理员，其余→分析师） */
  fmeaRole?: FmeaRole;
  /** 可访问的最高密级（缺省由账号角色推导：管理员→机密，其余→内部） */
  clearance?: FmeaClearance;
  /** 项目 / 产线范围（按「关联项目」包含匹配；空数组或缺省 = 不限） */
  fmeaScopes?: string[];
  createdAt: string;
  lastLoginAt: string | null;
}

/** 证据附件索引（文件本体在 FMEA 库 _attachments 目录） */
export interface FmeaAttachmentInfo {
  name: string;
  path: string;
  size: number;
  addedAt: string;
  addedBy: string;
}

/** 回收站条目（删除后保留，库管理员确认才销毁） */
export interface FmeaRecycleEntry {
  stamp: string;
  file: string;
  originalName: string;
  id: string;
  title: string;
  version: string;
  deletedAt: string;
  deletedBy: string;
  reason: string;
  /** 待确认 / 已恢复 / 已销毁 */
  status: string;
  restoredAt: string;
  restoredBy: string;
  purgedAt: string;
  purgedBy: string;
}

/** 旧版本只读归档：一个历史版本文件 */
export interface FmeaHistoryEntry {
  /** 归档文件名，如 FM-CAS-CASE-A-0001@V1.0-r3.parquet */
  name: string;
  /** 归档文件绝对路径（只读，路径限定在 _history 目录内） */
  path: string;
  /** 该快照的语义版本号 */
  version: string;
  /** 该快照的修订号 */
  revision: number;
  /** 归档时间（ISO） */
  savedAt: string;
  /** 文件大小（字节） */
  size: number;
}

export interface HistoryEntry {
  id: string;
  userId: string;
  username: string;
  /** 绑定的项目 ID；null 表示未绑定（临时计算） */
  projectId: string | null;
  formulaId: string;
  formulaTitle: string;
  /** 快照：计算时所用公式的版本号（旧记录无此字段） */
  formulaVersion?: string;
  /** 快照：计算时公式的生命周期状态 */
  formulaStatus?: string;
  domain: string;
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
  note: string;
  createdAt: string;
}

export interface Project {
  id: string;
  userId: string;
  /** 客户（项目名称的前半段，必填） */
  customer: string;
  /** 项目代号（项目名称的后半段，必填） */
  code: string;
  /** 客户 + 项目代号 自动拼接的展示名（如「长安 CS75-2025」） */
  name: string;
  /** 产品版本号（如 V1.0），用于同一产品的不同设计版本区分 */
  version: string;
  product: string;
  description: string;
  createdAt: string;
}

/** 由 customer + code 拼接项目展示名 */
export function composeProjectName(customer: string, code: string): string {
  const c = customer.trim();
  const d = code.trim();
  if (!c && !d) return '';
  if (!c) return d;
  if (!d) return c;
  return `${c} ${d}`;
}

export interface AuthResult {
  ok: boolean;
  message?: string;
  user?: CtrUser;
  rememberWarning?: string;
}

export interface LoginRequest {
  username: string;
  password: string;
  rememberUsername?: boolean;
  rememberPassword?: boolean;
}

export interface RememberedLogin {
  username: string;
  password: string;
  rememberUsername: boolean;
  rememberPassword: boolean;
}

export interface LicenseInfo {
  machineCode: string;
  activated: boolean;
  activatedAt: string | null;
}

/** 本地数据备份文件（名称、大小、最后修改时间） */
export interface BackupFile {
  name: string;
  size: number;
  mtime: string;
}

export type FeedbackStatus = 'pending_review' | 'rejected' | 'todo' | 'in_progress' | 'resolved' | 'closed';

export interface FeedbackAttachment {
  name: string;
  storedName: string;
  size: number;
  mime?: string;
  fullPath?: string;
  exists?: boolean;
}

export interface FeedbackHistoryEntry {
  status: FeedbackStatus;
  by: string;
  byDisplay: string;
  at: string;
  note: string;
}

export interface FeedbackRecord {
  schema: string;
  id: string;
  title: string;
  category: string;
  priority: string;
  description: string;
  createdAt: string;
  createdBy: string;
  createdByDisplay: string;
  edition: string;
  device: string;
  status: FeedbackStatus;
  decision: 'accepted' | 'rejected' | null;
  rejectReason: string;
  processingNote: string;
  actionPlan: string;
  processedBy: string;
  processedByDisplay: string;
  processedAt: string;
  updatedAt: string;
  attachments: FeedbackAttachment[];
  statusHistory: FeedbackHistoryEntry[];
}

export interface CtrApi {
  auth: {
    status(): Promise<{ hasAdmin: boolean; userCount: number }>;
    remembered(): Promise<RememberedLogin>;
    register(p: { username: string; password: string; displayName?: string; jobRole: JobRole }): Promise<AuthResult>;
    login(p: LoginRequest): Promise<AuthResult>;
    list(): Promise<CtrUser[]>;
    /** 修改用户信息与岗位角色（仅 CAE室主任 可调用）；修改后须重新登录 */
    updateUser(p: { username: string; displayName?: string; jobRole: JobRole }): Promise<{ ok: boolean; message?: string; user?: CtrUser; reloginRequired?: boolean }>;
    /** 暂停 / 启用账号（仅 CAE室主任 可调用） */
    setUserStatus(p: { username: string; suspended: boolean }): Promise<{ ok: boolean; message?: string; user?: CtrUser; reloginRequired?: boolean }>;
    /** 删除账号（仅 CAE室主任 可调用）；历史操作信息保留 */
    deleteUser(p: { username: string }): Promise<{ ok: boolean; message?: string }>;
    /** 重置指定账号密码（仅 CAE室主任 可调用） */
    adminResetPassword(p: { username: string; newPassword: string }): Promise<{ ok: boolean; message?: string; reloginRequired?: boolean }>;
    /** 本人修改密码；修改后须重新登录 */
    changePassword(p: { oldPassword: string; newPassword: string }): Promise<{ ok: boolean; message?: string; reloginRequired?: boolean }>;
    /** 修改指定用户的 FMEA 角色与密级（仅管理员可调用） */
    updateFmeaProfile(p: {
      username: string;
      fmeaRole: FmeaRole;
      clearance: FmeaClearance;
      /** 项目 / 产线范围（留空数组 = 不限） */
      fmeaScopes?: string[];
    }): Promise<{ ok: boolean; message?: string; user?: CtrUser }>;
  };
  history: {
    save(r: Omit<HistoryEntry, 'id' | 'createdAt'>): Promise<{ ok: boolean; entry: HistoryEntry }>;
    list(userId: string): Promise<HistoryEntry[]>;
    remove(id: string): Promise<{ ok: boolean }>;
  };
  project: {
    list(userId: string): Promise<Project[]>;
    create(p: { userId: string; customer: string; code: string; version?: string; product?: string; description?: string }): Promise<{ ok: boolean; message?: string; project?: Project }>;
    remove(id: string): Promise<{ ok: boolean }>;
  };
  license: {
    info(): Promise<LicenseInfo>;
    activate(code: string): Promise<{ ok: boolean; message?: string }>;
  };
  /** 本地数据备份与恢复（设置页） */
  maintenance: {
    backups(): Promise<{ ok: boolean; dir: string; files: BackupFile[] }>;
    backupNow(): Promise<{ ok: boolean; name?: string; message?: string }>;
    restore(name: string): Promise<{ ok: boolean; message?: string }>;
  };
  approval: {
    status(username: string): Promise<{
      enabled: boolean;
      port: number;
      isApprovalAdmin: boolean;
      serverRunning: boolean;
      ips: string[];
      clientHost: string;
      clientPort: string;
      /** 解密账号默认 IP */
      defaultHost: string;
      tokenTtlMs: number;
      tokenTtlMin: number;
    }>;
    startServer(): Promise<{ ok: boolean; message?: string; port?: number; ips?: string[] }>;
    stopServer(): Promise<{ ok: boolean; message?: string }>;
    listPending(): Promise<{
      requestId: string;
      fileName: string;
      operator: string;
      createdAt: number;
      fileHash: string;
    }[]>;
    resolve(p: { requestId: string; action: 'approve' | 'reject' }): Promise<{ ok: boolean; status?: string; message?: string }>;
    saveClientConfig(p: { hostname: string; port: number }): Promise<{ ok: boolean; message?: string }>;
    /** 读取审批服务端配置（端口与允许网段） */
    getServerConfig(): Promise<{
      ok: boolean;
      serverPort: number;
      allowedCidrs: string;
      effectiveCidrs: string[];
    }>;
    /** 保存允许访问审批服务的网段（立即生效） */
    setAllowedCidrs(p: { cidrs: string }): Promise<{ ok: boolean; message?: string; cidrs?: string[] }>;
    /** 测试与审批服务的连通性（GET /health） */
    testConnection(p: { hostname: string; port: number }): Promise<{ ok: boolean; message?: string }>;
    decryptWithToken(p: { token: string }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string; originalName?: string; message?: string }>;
    onNewRequest(cb: (req: { requestId: string; fileName: string; operator: string; createdAt: number }) => void): () => void;
    /** 导出方等待审批进度：phase = 'waiting' 表示已发出请求，'done' 表示流程结束 */
    onProgress(cb: (p: { phase: 'waiting' | 'done'; fileName: string }) => void): () => void;
  };
  file: {
    save(p: { defaultName: string; content?: string; buffer?: ArrayBuffer; encoding?: 'base64' | 'utf8' }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string; message?: string }>;
    saveDocx(p: { defaultName: string; base64: string }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string }>;
    savePdf(p: { defaultName: string; html: string }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string }>;
    saveXlsx(p: { defaultName: string; base64: string }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string }>;
    /** 桌面版：把归档报告原件另存到用户指定位置 */
    copyOut(p: { srcPath: string; defaultName: string }): Promise<{ ok: boolean; canceled?: boolean; filePath?: string; message?: string }>;
    /** 桌面版：取用户选择文件的真实路径（浏览器返回空串） */
    getPath(file: File): string;
  };
  pdf: {
    /** 桌面版：由主进程提取 PDF 文字层，pages 为逐页文本（用于 CAE 正文第一页取流量） */
    extractText(
      filePath: string,
    ): Promise<{ ok: boolean; text?: string; pages?: string[]; message?: string }>;
    /** 桌面版：主进程逐页 OCR（封面 + 试验项目表格所在页），返回版面行文本、表格中的试验项目与「接受标准」列流量 */
    ocrFirstPage(
      filePath: string,
    ): Promise<{ ok: boolean; text?: string; testItem?: string; flow?: string; flowUnit?: string; message?: string }>;
    /** 桌面版：内置阅读器——页数与首页尺寸（scale=1） */
    pageInfo(filePath: string): Promise<{ ok: boolean; pageCount?: number; width?: number; height?: number; message?: string }>;
    /** 桌面版：内置阅读器——渲染指定页为 PNG（打包后返回临时文件 url，开发模式返回 dataUrl） */
    renderPage(p: {
      filePath: string;
      page: number;
      scale: number;
    }): Promise<{ ok: boolean; pageCount?: number; page?: number; width?: number; height?: number; url?: string; dataUrl?: string; message?: string }>;
  };
  db: {
    archive(p: { base64: string; fileName: string; libType: 'calc' | 'test' | 'trusted' | 'cae' | 'material' | 'theory' | 'design' | 'fmea'; overwrite?: boolean }): Promise<{ ok: boolean; filePath?: string; targetDir?: string; message?: string }>;
    list(p: { libType: 'calc' | 'test' | 'trusted' | 'cae' | 'material' | 'theory' | 'design' | 'fmea' }): Promise<{ ok: boolean; dir?: string; files?: { name: string; size: number; mtime: string; fullPath: string }[]; message?: string }>;
    read(p: { fullPath: string }): Promise<{ ok: boolean; rows?: unknown[][]; sheetCount?: number; message?: string }>;
    /** 读取文本类归档；材料库 .parquet 由主进程转为 JSON 文本 */
    readText(p: { fullPath: string }): Promise<{ ok: boolean; text?: string; message?: string }>;
    pdfData(filePath: string): Promise<{ ok: boolean; fileUrl?: string; size?: number; message?: string }>;
    remove(p: { fullPath: string }): Promise<{ ok: boolean; message?: string }>;
    /** 重命名归档文件（编辑元数据 = 按归档规则改文件名，同目录移动） */
    rename(p: { fullPath: string; newName: string }): Promise<{ ok: boolean; fullPath?: string; name?: string; message?: string }>;
    ping(): Promise<{ reachable: boolean; root: string; calc: string; test: string; trusted: string; cae: string; material: string; kbeRoot: string; kbeTheory: string; kbeDesign: string; kbeFmea: string; kbeTraining: string }>;
  };
  material: {
    /** 材料库：以 Apache Parquet 写入一条记录 */
    write(p: { record: unknown; fileName: string; overwrite?: boolean }): Promise<{
      ok: boolean;
      exists?: boolean;
      filePath?: string;
      targetDir?: string;
      message?: string;
    }>;
  };
  fmea: {
    /** FMEA库：一张知识卡片写入一个 Parquet 文件 */
    write(p: { record: unknown; fileName: string; overwrite?: boolean }): Promise<{
      ok: boolean;
      exists?: boolean;
      filePath?: string;
      targetDir?: string;
      /** 本次保存前归档的历史版本文件名（未升版时为空） */
      archived?: string;
      message?: string;
    }>;
    /** 旧版本只读归档：列出某条目的历史版本 */
    history(p: { fileName: string }): Promise<{
      ok: boolean;
      entries?: FmeaHistoryEntry[];
      message?: string;
    }>;
    /** 旧版本只读归档：读取某个历史版本快照 */
    historyRead(p: { path: string }): Promise<{
      ok: boolean;
      record?: unknown;
      message?: string;
    }>;
    /** 证据附件：选择本地文件并复制进库内 _attachments 目录 */
    attachPick(p: { fileName: string; addedBy?: string }): Promise<{
      ok: boolean;
      canceled?: boolean;
      attachments?: FmeaAttachmentInfo[];
      message?: string;
    }>;
    /** 证据附件：用系统默认程序打开 */
    attachOpen(p: { path: string }): Promise<{ ok: boolean; message?: string }>;
    /** 待办提醒：桌面通知（系统通知中心） */
    reminderNotify(p: { title: string; body: string }): Promise<{ ok: boolean; message?: string }>;
    /** 待办提醒：留痕（谁在何时被提醒了哪些条目） */
    reminderLog(p: {
      kind: string;
      ids: string[];
      escalated?: string[];
      by?: string;
    }): Promise<{ ok: boolean; message?: string }>;
    /** 变更生效通知：登记（接收人来自引用记录） */
    noticePublish(p: { notice: unknown }): Promise<{ ok: boolean; id?: string; recipients?: number; message?: string }>;
    /** 变更生效通知：拉取当前用户的未读 / 已读通知 */
    notices(p: { username: string }): Promise<{ ok: boolean; notices?: FmeaNoticeItem[]; message?: string }>;
    /** 变更生效通知：标记已读（ids 为空表示全部） */
    noticeRead(p: { username: string; ids?: string[] }): Promise<{ ok: boolean; message?: string }>;
    /** 删除：移入回收站（软删除，需填写原因） */
    recycleDelete(p: {
      fullPath: string;
      id?: string;
      title?: string;
      version?: string;
      reason: string;
      by?: string;
    }): Promise<{ ok: boolean; stamp?: string; message?: string }>;
    /** 回收站清单 */
    recycleList(): Promise<{ ok: boolean; entries?: FmeaRecycleEntry[]; message?: string }>;
    /** 回收站：恢复 */
    recycleRestore(p: { stamp: string; by?: string }): Promise<{ ok: boolean; fullPath?: string; message?: string }>;
    /** 回收站：彻底销毁（仅库管理员） */
    recyclePurge(p: { stamp: string; by?: string }): Promise<{ ok: boolean; message?: string }>;
    /** 导出登记：记录一次导出（含密级、用途、接收方、是否需复核） */
    exportLog(p: { log: unknown }): Promise<{ ok: boolean; id?: string; message?: string }>;
    /** 导出登记清单（新的在前） */
    exportLogs(): Promise<{ ok: boolean; logs?: FmeaExportLog[]; message?: string }>;
    /** 导出复核：批准 / 驳回（仅库管理员、批准人、管理员） */
    exportReview(p: { id: string; decision: '批准' | '驳回'; by?: string }): Promise<{ ok: boolean; message?: string }>;
    /** FMEA库：按项目 id 筛选所有被该项目引用过的 FMEA 记录 */
    listByProject(p: { projectId: string }): Promise<{
      ok: boolean;
      records?: unknown[];
      message?: string;
    }>;
  };
  theory: {
    /** 知识理论：导入 PPT / Word / PDF 并统一转 PDF，返回入库记录 */
    import(p: {
      srcPath: string;
      title: string;
      author: string;
      publishedAt: string;
      category?: string;
      createdBy?: string;
      createdByDisplay?: string;
    }): Promise<{ ok: boolean; record?: unknown; pdfPath?: string; dir?: string; message?: string }>;
    /** 知识理论：列出已入库资料 */
    list(): Promise<{ ok: boolean; dir?: string; records?: unknown[]; message?: string }>;
    /** 知识理论：更新资料名 / 作者 / 日期 / 类别 */
    update(p: {
      id: string;
      title?: string;
      author?: string;
      publishedAt?: string;
      category?: string;
    }): Promise<{ ok: boolean; record?: unknown; message?: string }>;
    /** 知识理论：删除记录及归档 PDF */
    delete(p: { id: string }): Promise<{ ok: boolean; message?: string }>;
  };
  training: {
    /** 培训：导入资料并自动转 PDF，返回入库记录 */
    import(p: {
      srcPath: string;
      title: string;
      trainer: string;
      trainedAt: string;
      category?: string;
      createdBy?: string;
      createdByDisplay?: string;
    }): Promise<{ ok: boolean; record?: unknown; pdfPath?: string; dir?: string; message?: string }>;
    /** 培训：列出已入库资料 */
    list(): Promise<{ ok: boolean; dir?: string; records?: unknown[]; message?: string }>;
    /** 培训：读取资料封面文字，用于自动识别培训人与培训时间 */
    extractCover(filePath: string): Promise<{ ok: boolean; text?: string; message?: string }>;
    /** 培训：更新标题 / 培训人 / 时间 / 类别 */
    update(p: {
      id: string;
      title?: string;
      trainer?: string;
      trainedAt?: string;
      category?: string;
    }): Promise<{ ok: boolean; record?: unknown; message?: string }>;
    /** 培训：删除记录及归档 PDF */
    delete(p: { id: string }): Promise<{ ok: boolean; message?: string }>;
  };
  ppt: {
    /** 桌面版：PPT / PPTX 转文字版 PDF（PowerPoint / WPS / LibreOffice），返回临时路径与 base64 */
    toPdf(filePath: string): Promise<{ ok: boolean; pdfPath?: string; pdfBase64?: string; message?: string }>;
    /** 桌面版：清理转换产生的临时 PDF */
    cleanup(pdfPath: string): Promise<{ ok: boolean; message?: string }>;
  };
  kbe: {
    /** 知识经验库：按分类浏览网络共享目录（白名单分类，不接受任意路径） */
    browse(p: {
      category: 'standards' | 'guidelines' | 'lessons' | 'papers';
    }): Promise<{
      ok: boolean;
      dir?: string;
      /** 目录是否已创建；false 表示共享可达但目录缺失 */
      exists?: boolean;
      files?: { name: string; size: number; mtime: string; fullPath: string }[];
      message?: string;
    }>;
    /** 知识经验库资料：导入（PPT/Word/PDF 统一转 PDF）并写入元数据 */
    docImport(p: {
      category: 'standards' | 'guidelines' | 'lessons' | 'papers';
      srcPath: string;
      title: string;
      author?: string;
      publishedAt?: string;
      docCategory?: string;
      extras?: Record<string, string>;
      createdBy?: string;
      createdByDisplay?: string;
    }): Promise<{ ok: boolean; record?: unknown; pdfPath?: string; dir?: string; message?: string }>;
    /** 知识经验库资料：列出某分类下已入库资料 */
    docList(p: { category: 'standards' | 'guidelines' | 'lessons' | 'papers' }): Promise<{
      ok: boolean;
      dir?: string;
      exists?: boolean;
      records?: unknown[];
      message?: string;
    }>;
    /** 知识经验库资料：补录 / 修改元数据（含分类专属字段） */
    docUpdate(p: {
      category: 'standards' | 'guidelines' | 'lessons' | 'papers';
      id: string;
      title?: string;
      author?: string;
      publishedAt?: string;
      docCategory?: string;
      extras?: Record<string, string>;
    }): Promise<{ ok: boolean; record?: unknown; message?: string }>;
    /** 知识经验库资料：删除记录及归档 PDF */
    docDelete(p: { category: 'standards' | 'guidelines' | 'lessons' | 'papers'; id: string }): Promise<{
      ok: boolean;
      message?: string;
    }>;
    /** 知识经验库资料：引用到项目（写入 citations，与 FMEA 库同构） */
    docCite(p: {
      category: 'standards' | 'guidelines' | 'lessons' | 'papers';
      id: string;
      citation: {
        projectId: string;
        projectName: string;
        username: string;
        displayName: string;
        at: string;
        /** 引用说明：用于哪个零部件 / 为什么引用 */
        note?: string;
      };
    }): Promise<{ ok: boolean; record?: unknown; message?: string }>;
    /** 知识经验库：列出被某项目引用过的全部资料（导出计算书时按分类列出） */
    listByProject(p: { projectId: string }): Promise<{ ok: boolean; records?: unknown[]; message?: string }>;
  };
  feedback: {
    list(p?: { createdBy?: string }): Promise<{ ok: boolean; records?: FeedbackRecord[]; root?: string; message?: string }>;
    get(id: string): Promise<{ ok: boolean; record?: FeedbackRecord; message?: string }>;
    create(p: {
      title: string;
      category?: string;
      priority?: string;
      description: string;
      createdBy: string;
      createdByDisplay?: string;
      edition?: string;
      attachments: { name: string; base64: string; size: number; mime?: string }[];
    }): Promise<{ ok: boolean; record?: FeedbackRecord; message?: string }>;
    update(p: {
      id: string;
      action: 'reject' | 'accept' | 'start' | 'resolve' | 'close' | 'reopen' | 'edit';
      fields?: { rejectReason?: string; processingNote?: string; actionPlan?: string };
      actor: { username: string; displayName?: string };
    }): Promise<{ ok: boolean; record?: FeedbackRecord; message?: string }>;
    previewAttachment(p: { id: string; storedName: string }): Promise<{ ok: boolean; dataUrl?: string; mime?: string; message?: string }>;
  };
  /** CAE 任务管理：任务单、派工、接单、审核、验收、归档 */
  caeWork: {
    list(): Promise<{ ok: boolean; tasks: CaeTask[]; root?: string; message?: string }>;
    /** 新增或更新一条任务单；baseUpdatedAt 用于并发冲突校验 */
    save(p: {
      task: CaeTask;
      baseUpdatedAt?: string;
    }): Promise<{ ok: boolean; task?: CaeTask; conflict?: boolean; message?: string }>;
    /** 人员岗位设置（决定附表 12 岗位定额） */
    members(): Promise<{ ok: boolean; members: CaeMember[]; message?: string }>;
    saveMember(p: { member: CaeMember }): Promise<{ ok: boolean; member?: CaeMember; message?: string }>;
    /** 将所选模型复制到公共盘临时目录，返回可共享的路径 */
    uploadModel(p: { srcPath: string; code?: string }): Promise<{ ok: boolean; path?: string; message?: string }>;
  };
  app: {
    info(): Promise<{ version: string; dataDir: string }>;
    /** 桌面版：用系统默认程序打开文件（支持 UNC 路径） */
    openPath(filePath: string): Promise<{ ok: boolean; message?: string }>;
    /** 桌面版：主进程请求关闭窗口（存在未保存修改时由渲染进程弹层确认） */
    onCloseRequest(cb: () => void): () => void;
    /** 桌面版：回传关闭确认结果：pending=已收到请求，save/discard=允许关闭，cancel=取消关闭 */
    replyClose(action: 'pending' | 'save' | 'discard' | 'cancel'): Promise<{ ok: boolean; message?: string }>;
  };
  lab: {
    /** 读取实验库（LabStore）快照；null 表示尚无数据 */
    get(): Promise<unknown | null>;
    set(snapshot: unknown): Promise<{ ok: true } | { ok: false; error: string }>;
  };
  product: {
    /** 读取产品定义库快照（产品族 / 型号 / 需求 / 参数 / 基线）；null 表示尚无数据 */
    get(): Promise<ProductStore | null>;
    set(snapshot: ProductStore | null): Promise<{ ok: true } | { ok: false; error: string }>;
  };
  ai: {
    /** AI 公式优化：读取标定记录（草稿 / 审核 / 发布） */
    listCalibrations(): Promise<CalibrationRecord[]>;
    saveCalibrations(list: CalibrationRecord[]): Promise<{ ok: boolean; message?: string }>;
    /** 归档导入的 Excel：原始文件 + 映射后 CSV + meta，写入共享盘 ai\TrainCore */
    saveTrainingData(payload: TrainingDataPayload): Promise<{
      ok: boolean;
      dir?: string;
      message?: string;
    }>;
  };
  caeAi: {
    /** 功能脚本安装信息：脚本根目录、abaqus 命令、随包模板 */
    info(): Promise<CaeAiInfo>;
    /** 上次输入（下次启动软件时作为页面默认值） */
    getPrefs(): Promise<{ ok: boolean; prefs?: CaeAiPrefs }>;
    setPrefs(prefs: CaeAiPrefs): Promise<{ ok: boolean; message?: string }>;
    /** 选择 INP（支持多选，全部加入计算队列） */
    pickInp(): Promise<CaeAiPickResult>;
    /** 按 INP 命名规范解析客户/项目代号/产品/版本/日期/模态类型（仅解析，无副作用） */
    parseInpName(p: string): Promise<{ ok: boolean; info?: CaeAiInpNameInfo }>;
    pickDir(): Promise<CaeAiPickResult>;
    pickTemplate(): Promise<CaeAiPickResult>;
    /** 按界面输入生成 job.json（写入工作目录） */
    createJob(p: CaeAiJobInput): Promise<{
      ok: boolean;
      jobPath?: string;
      workDir?: string;
      jobName?: string;
      /** 报告输出完整路径：工作目录/标题-版本-日期.pptx */
      reportPath?: string;
      warning?: string;
      message?: string;
    }>;
    /** 模型准备任务：只写最小 job.json（导入 INP + 单元升阶 + 网格质量检查） */
    createPrepareJob(p: {
      inp: string;
      workDir: string;
      tempDir: string;
      abaqusVersion: string;
    }): Promise<{ ok: boolean; jobPath?: string; workDir?: string; message?: string }>;
    /** 仅重出报告：补齐上次备份结果、校验属于当前 INP 并重建 job.json */
    createReportJob(p: CaeAiJobInput): Promise<{
      ok: boolean;
      jobPath?: string;
      workDir?: string;
      jobName?: string;
      reportPath?: string;
      message?: string;
    }>;
    /** INP 材料检查：材料清单 + 各单元组材料属性 + 结论明细 */
    readMaterials(inp: string): Promise<CaeAiMaterialCheck>;
    /** 确认修改：把改动过的 E / ν / ρ 写回 INP（首次自动备份 .caeai-bak） */
    writeMaterials(p: {
      inp: string;
      rows: Array<{ name: string; eText: string; nuText: string; rhoText: string }>;
    }): Promise<{
      ok: boolean;
      changed?: number;
      backup?: string;
      mismatches?: string[];
      message?: string;
    }>;
    /** 读取模型准备结果（质量指标与错误单元） */
    readPrepare(workDir: string): Promise<{ ok: boolean; result?: CaeAiPrepareResult; message?: string }>;
    /** 删除错误单元并清理 *ELSET 引用 */
    removeBadElements(p: {
      inp: string;
      items: Array<{ part: string; label: number; types: string[] }>;
    }): Promise<{ ok: boolean; removed?: number; message?: string }>;
    /** 调用 CAE-AI_run.bat 执行任务，日志经 onLog 流式回传 */
    run(p: { jobPath: string; mode: CaeAiRunMode; abaqusVersion?: string }): Promise<{
      ok: boolean;
      runId?: string;
      workDir?: string;
      message?: string;
    }>;
    stop(runId: string): Promise<{ ok: boolean; message?: string }>;
    /** 最近一次任务的状态与已缓存的日志（页面重新打开时接回） */
    runState(): Promise<{ ok: boolean; run: CaeAiRunState | null }>;
    /** 清除已结束的任务记录 */
    clearRunState(): Promise<{ ok: boolean; message?: string }>;
    /** 打开原工具自带的 PowerShell 图形启动器 */
    launchGui(): Promise<{ ok: boolean; message?: string }>;
    /** 打开本次任务的工作目录或其中的报告文件 */
    openOutput(target: string): Promise<{ ok: boolean; message?: string }>;
    onLog(cb: (e: { runId: string; text: string }) => void): () => void;
    onDone(cb: (e: { runId: string; code: number | null }) => void): () => void;
  };
}

/** CAE_AI · abaqus 功能脚本安装信息 */
export interface CaeAiInfo {
  root: string;
  /** 图形启动器与批处理均存在时为 true */
  ready: boolean;
  gui: boolean;
  runner: boolean;
  /** 检测到的 abaqus.bat 路径，空串表示未找到 */
  abaqus: string;
  /** 随包报告模板路径，空串表示缺失 */
  template: string;
}

export interface CaeAiPickResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  /** 多选 INP 时返回全部路径（其余选择场景只有 path） */
  paths?: string[];
  /** 选择 INP 时同时返回所在目录，用于预填工作目录 */
  dir?: string;
  message?: string;
}

/** CAE_AI · abaqus 生成 job.json 所需的界面输入（字段与启动器 cae_ai_gui.ps1 一一对应） */
export interface CaeAiJobInput {
  inp: string;
  workDir: string;
  template: string;
  /** 客户（报告封面；留空回退 INP 文件名解析值） */
  customer: string;
  /** 产品 */
  product: string;
  /** 项目代号 */
  project: string;
  designer: string;
  reviewer: string;
  analyst: string;
  /** 版本，如 V1.0 */
  version: string;
  /** 时间 yyyy-MM-dd */
  date: string;
  /** 模态类型：自由模态 / 约束模态 */
  analysisType: 'free' | 'constrained';
  /** CPU 核数 1~256 */
  cpus: number;
  /** 内存 GB，0 = 不指定 */
  memGb: number;
  /** 模态阶数 1~200 */
  numEigen: number;
  /** 过滤下限 Hz */
  filterMinHz: number;
  /** 一阶目标频率（第 1 阶 >= 该值），null = 不判定 */
  targetHz: number | null;
  /** 过程临时文件目录（留空用 %TEMP%\CAE-AI） */
  tempDir: string;
  /** Abaqus 版本：auto / 2023 / 2025 / 2026 */
  abaqusVersion: string;
}

export type CaeAiRunMode = 'solve' | 'prepare' | 'report';

/** 主进程保留的任务状态：页面切走再回来时据此恢复「执行中 / 停止 / 日志」 */
export interface CaeAiRunState {
  runId: string;
  workDir: string;
  jobPath: string;
  mode: CaeAiRunMode | string;
  status: 'running' | 'done';
  code: number | null;
  /** 已缓存的日志（主进程侧有上限） */
  logs: string;
  startedAt: string;
  hasProcess: boolean;
}

/** CAE_AI 面板参数：报告信息 + 计算参数（全部以字符串保存，便于直接写回输入框） */
export interface CaeAiPanelPrefs {
  customer: string;
  project: string;
  product: string;
  analyst: string;
  designer: string;
  reviewer: string;
  date: string;
  version: string;
  cpus: string;
  mem: string;
  modes: string;
  filter: string;
  target: string;
  analysis: 'free' | 'constrained';
}

/** CAE_AI 上次输入：下次启动软件时作为默认值 */
export interface CaeAiPrefs {
  inp?: string;
  workDir?: string;
  template?: string;
  tempDir?: string;
  abaqusVersion?: string;
  panel?: Partial<CaeAiPanelPrefs>;
  queue?: { path: string; settings: Partial<CaeAiPanelPrefs> }[];
  currentQueue?: string;
}

/** INP 中检测到的材料（E / ν / ρ 可在界面直接改，再由「确认修改」写回 INP） */
export interface CaeAiMaterialRow {
  name: string;
  e: number | null;
  nu: number | null;
  rho: number | null;
  density: boolean;
  stiff: boolean;
}

/** INP 材料检查结果（对应启动器 Test-InpMaterials） */
export interface CaeAiMaterialCheck {
  ok: boolean;
  errors?: number;
  warns?: number;
  /** 逐材料 / 逐单元组的检查明细（[材料] / [OK] / [警告] / [错误]） */
  detail?: string;
  materials?: CaeAiMaterialRow[];
  message?: string;
}

/** 模型准备结果 prepare_result.json */
export interface CaeAiPrepareResult {
  ok: boolean;
  stage?: string;
  message?: string;
  input_inp?: string;
  stats?: { elements?: number; nodes?: number; instances?: number; import_seconds?: number };
  quality?: {
    elements?: number;
    over_limit?: number;
    excellent?: number;
    parts?: Array<{
      part: string;
      element_type: string;
      elements: number;
      aspect_max: number;
      aspect_mean: number;
      jac_min: number | null;
      skew_max: number | null;
      angle_min: number | null;
      angle_max: number | null;
      warp_max: number | null;
      over_limit: number;
      excellent: number;
      defect_count: number;
    }>;
    defects?: { total?: number; items?: Array<{ part: string; label: number; types: string[] }> };
  };
}

/** INP 文件名解析结果（对应 CAE-AI 启动器 Parse-InpName） */
export interface CaeAiInpNameInfo {
  /** INP 文件名（不含扩展名） */
  stem: string;
  customer: string;
  project: string;
  product: string;
  /** 模态类型：free=自由 / constrained=约束 / ''=未识别 */
  mode: '' | 'free' | 'constrained';
  version: string;
  /** 日期 YYYY-MM-DD，未识别为空串 */
  date: string;
}

export interface TrainingDataPayload {
  fileName: string;
  /** 原始文件内容（xlsx/xls/csv） */
  buffer?: ArrayBuffer;
  /** 映射后的数据行，每行 "频率,TL" */
  csv: string[];
  meta: Record<string, unknown>;
}

/**
 * 浏览器直开（非 Electron）时的内存实现，仅用于界面调试。
 * 桌面程序内始终使用 preload 注入的真实实现。
 */
const demoUser: CtrUser = {
  id: 'demo-user',
  username: 'demo',
  displayName: '演示用户',
  role: 'engineer',
  jobRole: 'CAE工程师',
  fmeaRole: '分析师',
  clearance: '内部',
  createdAt: new Date().toISOString(),
  lastLoginAt: null,
};

// 浏览器调试用的内存数据（刷新页面即丢失，仅保证交互流程可走通）
const mem = {
  history: [] as HistoryEntry[],
  projects: [] as Project[],
  lab: null as unknown,
  product: null as ProductStore | null,
  calibrations: [] as CalibrationRecord[],
  feedback: [] as FeedbackRecord[],
  feedbackSeq: 0,
  caeTasks: [] as CaeTask[],
  caeMembers: [] as CaeMember[],
};

const fallback: CtrApi = {
  auth: {
    status: async () => ({ hasAdmin: true, userCount: 1 }),
    remembered: async () => ({ username: '', password: '', rememberUsername: false, rememberPassword: false }),
    register: async () => ({ ok: false, message: '浏览器调试模式不支持注册' }),
    login: async (p) =>
      p.username === 'demo' && p.password === '123456'
        ? { ok: true, user: demoUser }
        : { ok: false, message: '演示账号：demo / 123456' },
    list: async () => [demoUser],
    updateUser: async () => ({ ok: false, message: '浏览器调试模式不支持修改用户' }),
    setUserStatus: async () => ({ ok: false, message: '浏览器调试模式不支持暂停账号' }),
    deleteUser: async () => ({ ok: false, message: '浏览器调试模式不支持删除账号' }),
    adminResetPassword: async () => ({ ok: false, message: '浏览器调试模式不支持重置密码' }),
    changePassword: async () => ({ ok: false, message: '浏览器调试模式不支持修改密码' }),
    updateFmeaProfile: async () => ({ ok: false, message: '浏览器调试模式不支持修改权限' }),
  },
  history: {
    save: async (r) => {
      const entry = { ...r, id: String(Date.now()), createdAt: new Date().toISOString() };
      mem.history.unshift(entry);
      return { ok: true, entry };
    },
    list: async (userId) => mem.history.filter((h) => h.userId === userId),
    remove: async (id) => {
      mem.history = mem.history.filter((h) => h.id !== id);
      return { ok: true };
    },
  },
  project: {
    list: async (userId) => mem.projects.filter((p) => p.userId === userId),
    create: async (p) => {
      const customer = p.customer.trim();
      const code = p.code.trim();
      if (!customer || !code) return { ok: false, message: '客户和项目代号均不能为空' };
      const name = composeProjectName(customer, code);
      if (mem.projects.some((x) => x.userId === p.userId && x.name === name)) {
        return { ok: false, message: '已存在同名项目' };
      }
      const project: Project = {
        id: String(Date.now()),
        userId: p.userId,
        customer,
        code,
        name,
        version: (p.version ?? '').trim(),
        product: p.product ?? '',
        description: p.description ?? '',
        createdAt: new Date().toISOString(),
      };
      mem.projects.push(project);
      return { ok: true, project };
    },
    remove: async (id) => {
      mem.projects = mem.projects.filter((p) => p.id !== id);
      for (const h of mem.history) if (h.projectId === id) h.projectId = null;
      return { ok: true };
    },
  },
  license: {
    info: async () => ({ machineCode: 'BROWSER-DEMO-00000-00000', activated: true, activatedAt: null }),
    activate: async () => ({ ok: true }),
  },
  maintenance: {
    backups: async () => ({ ok: true, dir: '浏览器调试模式不提供本地备份', files: [] }),
    backupNow: async () => ({ ok: false, message: '浏览器调试模式不支持备份' }),
    restore: async () => ({ ok: false, message: '浏览器调试模式不支持恢复' }),
  },
  approval: {
    status: async () => ({ enabled: false, port: 39125, isApprovalAdmin: false, serverRunning: false, ips: [], clientHost: '', clientPort: '', defaultHost: '10.1.1.246', tokenTtlMs: 300000, tokenTtlMin: 5 }),
    startServer: async () => ({ ok: false, message: '浏览器调试模式不支持审批服务' }),
    stopServer: async () => ({ ok: false, message: '浏览器调试模式不支持审批服务' }),
    listPending: async () => [],
    resolve: async () => ({ ok: false, message: '浏览器调试模式不支持审批操作' }),
    saveClientConfig: async () => ({ ok: false, message: '浏览器调试模式不支持配置' }),
    getServerConfig: async () => ({ ok: false, serverPort: 39125, allowedCidrs: '', effectiveCidrs: [] }),
    setAllowedCidrs: async () => ({ ok: false, message: '浏览器调试模式不支持配置' }),
    testConnection: async () => ({ ok: false, message: '浏览器调试模式不支持连接测试' }),
    decryptWithToken: async () => ({ ok: false, message: '浏览器调试模式不支持解密' }),
    onNewRequest: () => () => {},
    onProgress: () => () => {},
  },
  file: {
    save: async () => ({ ok: false, canceled: true }),
    saveDocx: async () => ({ ok: false, canceled: true }),
    savePdf: async () => ({ ok: false, canceled: true }),
    saveXlsx: async () => ({ ok: false, canceled: true }),
    copyOut: async () => ({ ok: false, message: '浏览器调试模式不支持导出本地文件' }),
    getPath: () => '',
  },
  pdf: {
    extractText: async () => ({ ok: false, message: '浏览器调试模式不支持主进程解析' }),
    ocrFirstPage: async () => ({ ok: false, message: '浏览器调试模式不支持系统 OCR' }),
    pageInfo: async () => ({ ok: false, message: '浏览器调试模式不支持内置 PDF 阅读器' }),
    renderPage: async () => ({ ok: false, message: '浏览器调试模式不支持内置 PDF 阅读器' }),
  },
  db: {
    archive: async () => ({ ok: false, message: '浏览器调试模式下无法写入 UNC 路径' }),
    list: async () => ({ ok: false, files: [] }),
    read: async () => ({ ok: false, rows: [] }),
    readText: async () => ({ ok: false, message: '浏览器调试模式无法读取 UNC 路径文件' }),
    pdfData: async () => ({ ok: false, message: '浏览器调试模式无法读取 UNC 路径 PDF' }),
    remove: async () => ({ ok: false, message: '浏览器调试模式无法删除服务器文件' }),
    rename: async () => ({ ok: false, message: '浏览器调试模式无法重命名服务器文件' }),
    ping: async () => ({ reachable: false, root: '', calc: '', test: '', trusted: '', cae: '', material: '', kbeRoot: '', kbeTheory: '', kbeDesign: '', kbeFmea: '', kbeTraining: '' }),
  },
  material: {
    write: async () => ({ ok: false, message: '浏览器调试模式无法写入 UNC 路径' }),
  },
  fmea: {
    write: async () => ({ ok: false, message: '浏览器调试模式无法写入 UNC 路径' }),
    listByProject: async () => ({ ok: false, records: [], message: '浏览器调试模式无法读取 FMEA 库' }),
    history: async () => ({ ok: false, entries: [], message: '浏览器调试模式无法读取历史版本' }),
    historyRead: async () => ({ ok: false, message: '浏览器调试模式无法读取历史版本' }),
    attachPick: async () => ({ ok: false, attachments: [], message: '浏览器调试模式无法留存附件' }),
    attachOpen: async () => ({ ok: false, message: '浏览器调试模式无法打开附件' }),
    reminderNotify: async () => ({ ok: false, message: '浏览器调试模式无法发送桌面通知' }),
    reminderLog: async () => ({ ok: true }),
    noticePublish: async () => ({ ok: true, recipients: 0 }),
    notices: async () => ({ ok: true, notices: [] }),
    noticeRead: async () => ({ ok: true }),
    recycleDelete: async () => ({ ok: false, message: '浏览器调试模式无法移入回收站' }),
    recycleList: async () => ({ ok: true, entries: [] }),
    recycleRestore: async () => ({ ok: false, message: '浏览器调试模式无法恢复' }),
    recyclePurge: async () => ({ ok: false, message: '浏览器调试模式无法销毁' }),
    exportLog: async () => ({ ok: true }),
    exportLogs: async () => ({ ok: true, logs: [] }),
    exportReview: async () => ({ ok: false, message: '浏览器调试模式无法复核导出' }),
  },
  theory: {
    import: async () => ({ ok: false, message: '浏览器调试模式无法写入 UNC 路径' }),
    list: async () => ({ ok: false, records: [], message: '浏览器调试模式无法读取 UNC 路径' }),
    update: async () => ({ ok: false, message: '浏览器调试模式无法更新知识理论' }),
    delete: async () => ({ ok: false, message: '浏览器调试模式无法删除知识理论' }),
  },
  training: {
    import: async () => ({ ok: false, message: '浏览器调试模式无法写入 UNC 路径' }),
    list: async () => ({ ok: false, records: [], message: '浏览器调试模式无法读取 UNC 路径' }),
    extractCover: async () => ({ ok: false, message: '浏览器调试模式无法读取本地资料封面' }),
    update: async () => ({ ok: false, message: '浏览器调试模式无法更新培训资料' }),
    delete: async () => ({ ok: false, message: '浏览器调试模式无法删除培训资料' }),
  },
  ppt: {
    toPdf: async () => ({ ok: false, message: '浏览器调试模式不支持 PPT 转 PDF' }),
    cleanup: async () => ({ ok: false, message: '浏览器调试模式不支持清理临时文件' }),
  },
  kbe: {
    browse: async () => ({ ok: false, files: [], message: '浏览器调试模式无法访问知识经验库共享目录' }),
    docImport: async () => ({ ok: false, message: '浏览器调试模式不支持导入，请在桌面程序中使用' }),
    docList: async () => ({ ok: false, records: [], message: '浏览器调试模式无法访问知识经验库共享目录' }),
    docUpdate: async () => ({ ok: false, message: '浏览器调试模式无法访问知识经验库共享目录' }),
    docDelete: async () => ({ ok: false, message: '浏览器调试模式无法访问知识经验库共享目录' }),
    docCite: async () => ({ ok: false, message: '浏览器调试模式无法访问知识经验库共享目录' }),
    listByProject: async () => ({ ok: false, records: [], message: '浏览器调试模式无法访问知识经验库共享目录' }),
  },
  feedback: {
    list: async (p) => ({
      ok: true,
      records: mem.feedback.filter((r) => !p?.createdBy || r.createdBy === p.createdBy),
      root: '(浏览器调试)',
    }),
    get: async (id) => {
      const r = mem.feedback.find((x) => x.id === id);
      return r ? { ok: true, record: r } : { ok: false, message: '找不到反馈' };
    },
    create: async (p) => {
      const now = new Date().toISOString();
      mem.feedbackSeq += 1;
      const record: FeedbackRecord = {
        schema: 'ctr-feedback-v1',
        id: `FB-${new Date().getFullYear()}-${String(mem.feedbackSeq).padStart(4, '0')}`,
        title: p.title,
        category: p.category || '建议',
        priority: p.priority || '中',
        description: p.description,
        createdAt: now,
        createdBy: p.createdBy,
        createdByDisplay: p.createdByDisplay || p.createdBy,
        edition: p.edition || '',
        device: 'browser',
        status: 'pending_review',
        decision: null,
        rejectReason: '',
        processingNote: '',
        actionPlan: '',
        processedBy: '',
        processedByDisplay: '',
        processedAt: '',
        updatedAt: now,
        attachments: (p.attachments || []).map((a, i) => ({ name: a.name, storedName: `${i}_${a.name}`, size: a.size, mime: a.mime })),
        statusHistory: [{ status: 'pending_review', by: p.createdBy, byDisplay: p.createdByDisplay || '', at: now, note: '提交反馈' }],
      };
      mem.feedback.unshift(record);
      return { ok: true, record };
    },
    update: async (p) => {
      const r = mem.feedback.find((x) => x.id === p.id);
      if (!r) return { ok: false, message: '找不到反馈' };
      if (p.fields) {
        if (typeof p.fields.rejectReason === 'string') r.rejectReason = p.fields.rejectReason;
        if (typeof p.fields.processingNote === 'string') r.processingNote = p.fields.processingNote;
        if (typeof p.fields.actionPlan === 'string') r.actionPlan = p.fields.actionPlan;
      }
      const now = new Date().toISOString();
      const by = p.actor.username;
      const byDisplay = p.actor.displayName || by;
      if (p.action === 'reject') r.status = 'rejected';
      else if (p.action === 'accept') r.status = 'todo';
      else if (p.action === 'start') r.status = 'in_progress';
      else if (p.action === 'resolve') r.status = 'resolved';
      else if (p.action === 'close') r.status = 'closed';
      else if (p.action === 'reopen') r.status = 'todo';
      r.statusHistory.push({ status: r.status, by, byDisplay, at: now, note: p.action });
      r.processedBy = by;
      r.processedByDisplay = byDisplay;
      r.processedAt = now;
      r.updatedAt = now;
      return { ok: true, record: r };
    },
    previewAttachment: async () => ({ ok: false, message: '浏览器调试模式无附件' }),
  },
  caeWork: {
    list: async () => ({ ok: true, tasks: mem.caeTasks, root: '(浏览器调试)' }),
    save: async ({ task, baseUpdatedAt }) => {
      const idx = mem.caeTasks.findIndex((t) => t.id === task.id);
      if (idx >= 0) {
        if (baseUpdatedAt && mem.caeTasks[idx].updatedAt !== baseUpdatedAt) {
          return { ok: false, conflict: true, message: '该任务单已被他人更新，请刷新后重试' };
        }
        mem.caeTasks[idx] = task;
      } else {
        mem.caeTasks.push(task);
      }
      return { ok: true, task };
    },
    members: async () => ({ ok: true, members: mem.caeMembers }),
    saveMember: async ({ member }) => {
      const idx = mem.caeMembers.findIndex((m) => m.username === member.username);
      if (idx >= 0) mem.caeMembers[idx] = member;
      else mem.caeMembers.push(member);
      return { ok: true, member };
    },
    uploadModel: async () => ({ ok: false, message: '浏览器调试模式不支持上传模型' }),
  },
  app: {
    info: async () => ({ version: '0.1.0-browser', dataDir: '(浏览器调试)' }),
    openPath: async () => ({ ok: false, message: '浏览器调试模式无法调用本地程序打开文件' }),
    onCloseRequest: () => () => {},
    replyClose: async () => ({ ok: true }),
  },
  lab: {
    get: async () => mem.lab,
    set: async (snapshot) => {
      mem.lab = snapshot ?? null;
      return { ok: true as const };
    },
  },
  product: {
    get: async () => mem.product,
    set: async (snapshot) => {
      mem.product = snapshot ?? null;
      return { ok: true as const };
    },
  },
  ai: {
    listCalibrations: async () => mem.calibrations,
    saveCalibrations: async (list) => {
      mem.calibrations = list;
      return { ok: true };
    },
    saveTrainingData: async () => ({
      ok: false,
      message: '浏览器预览模式不支持写入网络共享，请在桌面客户端中导入。',
    }),
  },
  caeAi: {
    info: async () => ({
      root: '(浏览器调试)',
      ready: false,
      gui: false,
      runner: false,
      abaqus: '',
      template: '',
    }),
    getPrefs: async () => ({ ok: true, prefs: {} }),
    setPrefs: async () => ({ ok: true }),
    pickInp: async () => ({ ok: false, message: '浏览器调试模式无法选择本地文件' }),
    parseInpName: async () => ({ ok: false, message: '浏览器调试模式无法解析 INP 文件名' }),
    pickDir: async () => ({ ok: false, message: '浏览器调试模式无法选择本地目录' }),
    pickTemplate: async () => ({ ok: false, message: '浏览器调试模式无法选择本地文件' }),
    createJob: async () => ({ ok: false, message: '浏览器调试模式无法生成任务文件' }),
    createPrepareJob: async () => ({ ok: false, message: '浏览器调试模式无法生成任务文件' }),
    createReportJob: async () => ({ ok: false, message: '浏览器调试模式无法生成任务文件' }),
    readMaterials: async () => ({ ok: false, message: '浏览器调试模式无法读取 INP 材料' }),
    writeMaterials: async () => ({ ok: false, message: '浏览器调试模式无法写入 INP' }),
    readPrepare: async () => ({ ok: false, message: '浏览器调试模式无法读取模型准备结果' }),
    removeBadElements: async () => ({ ok: false, message: '浏览器调试模式无法修改 INP' }),
    run: async () => ({ ok: false, message: '浏览器调试模式无法调用 Abaqus' }),
    stop: async () => ({ ok: false, message: '浏览器调试模式无运行中的任务' }),
    runState: async () => ({ ok: true, run: null }),
    clearRunState: async () => ({ ok: true }),
    launchGui: async () => ({ ok: false, message: '浏览器调试模式无法启动图形界面' }),
    openOutput: async () => ({ ok: false, message: '浏览器调试模式无法打开本地目录' }),
    onLog: () => () => {},
    onDone: () => () => {},
  },
};

export const api: CtrApi = (window as unknown as { ctr?: CtrApi }).ctr ?? fallback;

export const isDesktop = !!(window as unknown as { ctr?: CtrApi }).ctr;
