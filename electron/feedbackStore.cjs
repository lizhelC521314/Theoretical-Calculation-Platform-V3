/**
 * 意见反馈存储层（主进程）。
 *
 * 所有版本统一写入共享盘（dataPaths.feedback.root），不随版本数据根变化：
 *   <root>\<year>\FB-YYYY-NNNN\
 *     meta.json          记录主体（含状态机、处理意见、推进计划、时间线）
 *     attachments\       截图与附件原件
 *
 * 写 meta.json 采用「临时文件 → 原子替换」，避免共享盘并发写入损坏。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const SCHEMA = 'ctr-feedback-v1';
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const ALLOWED_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'txt', 'zip', 'rar', '7z',
]);

/** 状态机：状态 → 允许流转到的下一状态集合 */
const TRANSITIONS = {
  pending_review: ['rejected', 'todo'],
  rejected: ['todo'],
  todo: ['in_progress', 'closed'],
  in_progress: ['resolved', 'closed'],
  resolved: ['closed', 'in_progress'],
  closed: ['todo'],
};

function safeName(name) {
  return String(name || 'file').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function nextId(root) {
  const year = new Date().getFullYear();
  const yearDir = path.join(root, String(year));
  ensureDir(yearDir);
  const re = new RegExp(`^FB-${year}-(\\d{4,})$`, 'i');
  let max = 0;
  if (fs.existsSync(yearDir)) {
    for (const n of fs.readdirSync(yearDir)) {
      const m = n.match(re);
      if (m) max = Math.max(max, Number(m[1]));
    }
  }
  return `FB-${year}-${String(max + 1).padStart(4, '0')}`;
}

function recordDir(root, id) {
  const m = /^FB-(\d{4})-/.exec(id);
  const year = m ? m[1] : String(new Date().getFullYear());
  return path.join(root, year, id);
}

function attachmentsMeta(dir, record) {
  const attachDir = path.join(dir, 'attachments');
  return (record.attachments || []).map((a) => ({
    ...a,
    fullPath: path.join(attachDir, a.storedName),
    exists: fs.existsSync(path.join(attachDir, a.storedName)),
  }));
}

function loadRecord(root, id) {
  const dir = recordDir(root, id);
  const metaFile = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaFile)) return null;
  const rec = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  rec.attachments = attachmentsMeta(dir, rec);
  return rec;
}

module.exports = function createFeedbackStore({ root }) {
  function withAttachments(rec) {
    if (!rec) return rec;
    const dir = recordDir(root, rec.id);
    return { ...rec, attachments: attachmentsMeta(dir, rec) };
  }

  function list({ createdBy } = {}) {
    ensureDir(root);
    const records = [];
    for (const yearName of fs.readdirSync(root)) {
      const yearDir = path.join(root, yearName);
      let stat;
      try { stat = fs.statSync(yearDir); } catch { continue; }
      if (!stat.isDirectory()) continue;
      for (const idName of fs.readdirSync(yearDir)) {
        if (!/^FB-\d{4}-\d{4,}$/i.test(idName)) continue;
        try {
          const rec = loadRecord(root, idName);
          if (!rec || rec.schema !== SCHEMA) continue;
          if (createdBy && rec.createdBy !== createdBy) continue;
          records.push(rec);
        } catch {}
      }
    }
    records.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return records;
  }

  function get(id) {
    return loadRecord(root, id);
  }

  function previewAttachment(id, storedName) {
    const dir = recordDir(root, id);
    const file = path.join(dir, 'attachments', safeName(storedName));
    if (!fs.existsSync(file)) return null;
    const buf = fs.readFileSync(file);
    const ext = path.extname(file).slice(1).toLowerCase();
    const mime =
      ext === 'png' ? 'image/png'
        : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
          : ext === 'gif' ? 'image/gif'
            : ext === 'webp' ? 'image/webp'
              : ext === 'bmp' ? 'image/bmp'
                : 'application/octet-stream';
    return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, mime };
  }

  function create(input) {
    const title = String(input.title || '').trim();
    const description = String(input.description || '').trim();
    if (!title) return { ok: false, message: '请填写标题' };
    if (!description) return { ok: false, message: '请填写反馈描述' };

    const id = nextId(root);
    const dir = recordDir(root, id);
    const attachDir = path.join(dir, 'attachments');
    ensureDir(attachDir);

    const attachments = [];
    for (const att of input.attachments || []) {
      const name = safeName(att.name);
      const ext = path.extname(name).slice(1).toLowerCase();
      if (!ALLOWED_EXT.has(ext)) {
        return { ok: false, message: `不支持的附件类型：${name}` };
      }
      const size = Number(att.size || 0);
      if (size > MAX_ATTACHMENT_BYTES) {
        return { ok: false, message: `附件超过 20MB：${name}` };
      }
      const base64 = String(att.base64 || '').replace(/^data:[^;]+;base64,/, '');
      if (!base64) continue;
      const buf = Buffer.from(base64, 'base64');
      const storedName = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${name}`;
      fs.writeFileSync(path.join(attachDir, storedName), buf);
      attachments.push({ name, storedName, size: buf.length, mime: att.mime || '' });
    }

    const now = new Date().toISOString();
    const record = {
      schema: SCHEMA,
      id,
      title,
      category: String(input.category || '建议'),
      priority: String(input.priority || '中'),
      description,
      createdAt: now,
      createdBy: String(input.createdBy || ''),
      createdByDisplay: String(input.createdByDisplay || input.createdBy || ''),
      edition: String(input.edition || ''),
      device: input.device || os.hostname(),
      status: 'pending_review',
      decision: null,
      rejectReason: '',
      processingNote: '',
      actionPlan: '',
      processedBy: '',
      processedByDisplay: '',
      processedAt: '',
      updatedAt: now,
      attachments,
      statusHistory: [
        { status: 'pending_review', by: String(input.createdBy || ''), byDisplay: String(input.createdByDisplay || ''), at: now, note: '提交反馈' },
      ],
    };
    writeJsonAtomic(path.join(dir, 'meta.json'), record);
    return { ok: true, record: withAttachments(record) };
  }

  function canTransition(from, to) {
    return (TRANSITIONS[from] || []).includes(to);
  }

  function pushHistory(rec, status, by, byDisplay, note) {
    rec.statusHistory = rec.statusHistory || [];
    rec.statusHistory.push({ status, by, byDisplay, at: new Date().toISOString(), note });
  }

  /**
   * 更新反馈（仅管理者调用，由主进程做版本写保护）。
   * action: reject | accept | start | resolve | close | reopen | edit
   * 可附带 fields: { rejectReason, processingNote, actionPlan }
   */
  function update(id, action, fields, actor) {
    const rec = loadRecord(root, id);
    if (!rec) return { ok: false, message: `找不到反馈 ${id}` };

    const by = String((actor && actor.username) || '');
    const byDisplay = String((actor && actor.displayName) || by);
    const now = new Date().toISOString();

    // 可直接编辑的文本字段（任意状态）
    if (fields && typeof fields.processingNote === 'string') rec.processingNote = fields.processingNote;
    if (fields && typeof fields.actionPlan === 'string') rec.actionPlan = fields.actionPlan;
    if (fields && typeof fields.rejectReason === 'string') rec.rejectReason = fields.rejectReason;

    let target = null;
    let historyNote = '';
    switch (action) {
      case 'reject':
        if (!rec.rejectReason || !String(rec.rejectReason).trim()) {
          return { ok: false, message: '拒绝时必须填写理由' };
        }
        target = 'rejected';
        historyNote = '拒绝';
        rec.decision = 'rejected';
        break;
      case 'accept':
        target = 'todo';
        historyNote = '受理（接受）';
        rec.decision = 'accepted';
        break;
      case 'start':
        target = 'in_progress';
        historyNote = '开始处理';
        break;
      case 'resolve':
        target = 'resolved';
        historyNote = '标记已处理';
        break;
      case 'close':
        target = 'closed';
        historyNote = '关闭';
        break;
      case 'reopen':
        target = 'todo';
        historyNote = '重新打开';
        break;
      case 'edit':
        historyNote = '更新处理信息';
        break;
      default:
        return { ok: false, message: `未知操作：${action}` };
    }

    if (target) {
      if (!canTransition(rec.status, target)) {
        return { ok: false, message: `当前状态「${rec.status}」不允许执行该操作` };
      }
      rec.status = target;
    }
    pushHistory(rec, rec.status, by, byDisplay, historyNote);
    rec.processedBy = by;
    rec.processedByDisplay = byDisplay;
    rec.processedAt = now;
    rec.updatedAt = now;

    writeJsonAtomic(path.join(recordDir(root, id), 'meta.json'), rec);
    return { ok: true, record: withAttachments(rec) };
  }

  return { list, get, create, update, previewAttachment, root, MAX_ATTACHMENT_BYTES };
};
