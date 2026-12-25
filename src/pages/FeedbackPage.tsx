import { useEffect, useMemo, useState } from 'react';
import { api, type CtrUser, type FeedbackRecord, type FeedbackStatus } from '@app/api';
import { IS_STANDARD, EDITION_LABEL } from '../edition';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_PRIORITIES,
  FEEDBACK_STATUS_LABELS,
  FEEDBACK_STATUS_COLORS,
  MAX_FEEDBACK_ATTACHMENT_BYTES,
  ALLOWED_FEEDBACK_EXT,
  formatBytes,
  fileIsImage,
  fileToBase64,
  formatDateTime,
} from '../feedback/constants';

interface PendingAttachment {
  file: File;
  previewUrl?: string;
}

type Tab = 'list' | 'submit';

/** 管理者可执行的状态动作 */
function actionsFor(status: FeedbackStatus): { action: 'accept' | 'reject' | 'start' | 'resolve' | 'close' | 'reopen'; label: string; tone: 'primary' | 'danger' | 'ghost' }[] {
  switch (status) {
    case 'pending_review':
      return [
        { action: 'accept', label: '接受', tone: 'primary' },
        { action: 'reject', label: '拒绝', tone: 'danger' },
      ];
    case 'todo':
      return [
        { action: 'start', label: '开始处理', tone: 'primary' },
        { action: 'close', label: '关闭', tone: 'ghost' },
      ];
    case 'in_progress':
      return [
        { action: 'resolve', label: '标记已处理', tone: 'primary' },
        { action: 'close', label: '关闭', tone: 'ghost' },
      ];
    case 'resolved':
      return [
        { action: 'close', label: '关闭', tone: 'primary' },
        { action: 'reopen', label: '重新打开', tone: 'ghost' },
      ];
    case 'closed':
      return [{ action: 'reopen', label: '重新打开', tone: 'ghost' }];
    case 'rejected':
      return [{ action: 'reopen', label: '重新受理', tone: 'primary' }];
    default:
      return [];
  }
}

export default function FeedbackPage({ user }: { user: CtrUser }) {
  const isManager = !IS_STANDARD;

  const [tab, setTab] = useState<Tab>('list');
  const [records, setRecords] = useState<FeedbackRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [root, setRoot] = useState('');

  const [fStatus, setFStatus] = useState('');
  const [fCategory, setFCategory] = useState('');
  const [fPriority, setFPriority] = useState('');
  const [fKeyword, setFKeyword] = useState('');
  const [fSubmitter, setFSubmitter] = useState('');

  const [selected, setSelected] = useState<FeedbackRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [processingNote, setProcessingNote] = useState('');
  const [actionPlan, setActionPlan] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [imageCache, setImageCache] = useState<Record<string, string>>({});

  // 提交表单
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>(FEEDBACK_CATEGORIES[0]);
  const [priority, setPriority] = useState<string>(FEEDBACK_PRIORITIES[1]);
  const [description, setDescription] = useState('');
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [submitError, setSubmitError] = useState('');

  const refresh = async () => {
    setLoading(true);
    setError('');
    const res = isManager ? await api.feedback.list() : await api.feedback.list({ createdBy: user.username });
    setLoading(false);
    if (!res.ok) {
      setError(res.message || '加载失败');
      setRecords([]);
      return;
    }
    setRoot(res.root || '');
    setRecords(res.records || []);
  };

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = useMemo(() => {
    return records.filter((r) => {
      if (fStatus && r.status !== fStatus) return false;
      if (fCategory && r.category !== fCategory) return false;
      if (fPriority && r.priority !== fPriority) return false;
      if (fSubmitter) {
        const hay = `${r.createdByDisplay} ${r.createdBy}`.toLowerCase();
        if (!hay.includes(fSubmitter.trim().toLowerCase())) return false;
      }
      if (fKeyword) {
        const hay = `${r.id} ${r.title} ${r.description} ${r.category} ${r.priority}`.toLowerCase();
        if (!hay.includes(fKeyword.trim().toLowerCase())) return false;
      }
      return true;
    });
  }, [records, fStatus, fCategory, fPriority, fSubmitter, fKeyword]);

  const openDetail = async (id: string) => {
    const res = await api.feedback.get(id);
    if (!res.ok || !res.record) {
      setError(res.message || '加载失败');
      return;
    }
    const rec = res.record;
    setSelected(rec);
    setProcessingNote(rec.processingNote || '');
    setActionPlan(rec.actionPlan || '');
    setRejectReason(rec.rejectReason || '');
    setImageCache({});
    // 预加载图片缩略图
    const cache: Record<string, string> = {};
    for (const att of rec.attachments || []) {
      if (fileIsImage(att.name) && att.exists !== false) {
        const p = await api.feedback.previewAttachment({ id, storedName: att.storedName });
        if (p.ok && p.dataUrl) cache[att.storedName] = p.dataUrl;
      }
    }
    setImageCache(cache);
  };

  const closeDetail = () => setSelected(null);

  const doAction = async (action: 'accept' | 'reject' | 'start' | 'resolve' | 'close' | 'reopen') => {
    if (!selected) return;
    if (action === 'reject' && !rejectReason.trim()) {
      setError('拒绝时必须填写理由');
      return;
    }
    setBusy(true);
    const res = await api.feedback.update({
      id: selected.id,
      action,
      fields: { rejectReason, processingNote, actionPlan },
      actor: { username: user.username, displayName: user.displayName },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || '操作失败');
      return;
    }
    setError('');
    if (res.record) {
      setSelected(res.record);
      setProcessingNote(res.record.processingNote || '');
      setActionPlan(res.record.actionPlan || '');
      setRejectReason(res.record.rejectReason || '');
    }
    refresh();
  };

  const saveEdit = async () => {
    if (!selected) return;
    setBusy(true);
    const res = await api.feedback.update({
      id: selected.id,
      action: 'edit',
      fields: { processingNote, actionPlan, rejectReason },
      actor: { username: user.username, displayName: user.displayName },
    });
    setBusy(false);
    if (!res.ok) {
      setError(res.message || '保存失败');
      return;
    }
    setError('');
    if (res.record) setSelected(res.record);
    refresh();
  };

  const addFiles = (files: FileList | File[]) => {
    const arr = Array.from(files);
    const accepted: PendingAttachment[] = [];
    for (const file of arr) {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      if (!ALLOWED_FEEDBACK_EXT.includes(ext)) {
        setSubmitError(`不支持的附件类型：${file.name}`);
        continue;
      }
      if (file.size > MAX_FEEDBACK_ATTACHMENT_BYTES) {
        setSubmitError(`附件超过 20MB：${file.name}`);
        continue;
      }
      accepted.push({
        file,
        previewUrl: fileIsImage(file.name) ? URL.createObjectURL(file) : undefined,
      });
    }
    setPending((prev) => [...prev, ...accepted]);
  };

  const removePending = (idx: number) => {
    setPending((prev) => {
      const next = [...prev];
      const [removed] = next.splice(idx, 1);
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      return next;
    });
  };

  useEffect(() => {
    return () => {
      pending.forEach((p) => p.previewUrl && URL.revokeObjectURL(p.previewUrl));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files: File[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };

  const submit = async () => {
    if (!title.trim()) {
      setSubmitError('请填写标题');
      return;
    }
    if (!description.trim()) {
      setSubmitError('请填写反馈描述');
      return;
    }
    setSubmitError('');
    setBusy(true);
    try {
      const attachments = [];
      for (const p of pending) {
        attachments.push(await fileToBase64(p.file));
      }
      const res = await api.feedback.create({
        title: title.trim(),
        category,
        priority,
        description: description.trim(),
        createdBy: user.username,
        createdByDisplay: user.displayName,
        edition: EDITION_LABEL,
        attachments,
      });
      setBusy(false);
      if (!res.ok) {
        setSubmitError(res.message || '提交失败');
        return;
      }
      // 重置表单
      pending.forEach((p) => p.previewUrl && URL.revokeObjectURL(p.previewUrl));
      setTitle('');
      setCategory(FEEDBACK_CATEGORIES[0]);
      setPriority(FEEDBACK_PRIORITIES[1]);
      setDescription('');
      setPending([]);
      setTab('list');
      refresh();
    } catch (err) {
      setBusy(false);
      setSubmitError(String((err as Error)?.message || err));
    }
  };

  const listTitle = isManager ? '全部反馈' : '我的反馈';

  return (
    <div className="feedback-page" onPaste={tab === 'submit' ? handlePaste : undefined}>
      <div className="feedback-header">
        <div>
          <h2>意见反馈</h2>
          <div className="feedback-sub">
            {isManager ? '管理者：查看全部反馈并填写处理意见与推进计划' : '使用者：提交反馈并查看自己反馈的处理结果'}
            {root ? <span className="feedback-root">数据位置：{root}</span> : null}
          </div>
        </div>
      </div>

      <div className="feedback-tabs">
        <button className={`feedback-tab ${tab === 'list' ? 'active' : ''}`} onClick={() => setTab('list')}>
          {listTitle}
        </button>
        <button className={`feedback-tab ${tab === 'submit' ? 'active' : ''}`} onClick={() => setTab('submit')}>
          提交反馈
        </button>
      </div>

      {error ? <div className="feedback-error">{error}</div> : null}

      {tab === 'list' ? (
        <div className="feedback-list">
          <div className="feedback-toolbar">
            <select value={fStatus} onChange={(e) => setFStatus(e.target.value)}>
              <option value="">全部状态</option>
              {(Object.keys(FEEDBACK_STATUS_LABELS) as FeedbackStatus[]).map((s) => (
                <option key={s} value={s}>{FEEDBACK_STATUS_LABELS[s]}</option>
              ))}
            </select>
            <select value={fCategory} onChange={(e) => setFCategory(e.target.value)}>
              <option value="">全部分类</option>
              {FEEDBACK_CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select value={fPriority} onChange={(e) => setFPriority(e.target.value)}>
              <option value="">全部优先级</option>
              {FEEDBACK_PRIORITIES.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            {isManager ? (
              <input
                className="feedback-input"
                placeholder="按提交人筛选"
                value={fSubmitter}
                onChange={(e) => setFSubmitter(e.target.value)}
              />
            ) : null}
            <input
              className="feedback-input feedback-input-grow"
              placeholder="搜索编号 / 标题 / 描述"
              value={fKeyword}
              onChange={(e) => setFKeyword(e.target.value)}
            />
            <button className="fb-btn fb-btn-ghost" onClick={refresh} disabled={loading}>
              {loading ? '加载中…' : '刷新'}
            </button>
          </div>

          {filtered.length === 0 ? (
            <div className="feedback-empty">{loading ? '加载中…' : '暂无反馈记录'}</div>
          ) : (
            <table className="feedback-table">
              <thead>
                <tr>
                  <th style={{ width: 150 }}>编号</th>
                  <th>标题</th>
                  <th style={{ width: 80 }}>分类</th>
                  <th style={{ width: 70 }}>优先级</th>
                  <th style={{ width: 90 }}>状态</th>
                  {isManager ? <th style={{ width: 110 }}>提交人</th> : null}
                  <th style={{ width: 150 }}>提交时间</th>
                  <th style={{ width: 70 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr key={r.id} className="feedback-row" onClick={() => openDetail(r.id)}>
                    <td className="fb-mono">{r.id}</td>
                    <td className="fb-title-cell">{r.title}</td>
                    <td>{r.category}</td>
                    <td>{r.priority}</td>
                    <td>
                      <span className={`feedback-badge feedback-status-${FEEDBACK_STATUS_COLORS[r.status]}`}>
                        {FEEDBACK_STATUS_LABELS[r.status]}
                      </span>
                    </td>
                    {isManager ? <td>{r.createdByDisplay || r.createdBy}</td> : null}
                    <td>{formatDateTime(r.createdAt)}</td>
                    <td>
                      <button
                        className="fb-btn fb-btn-ghost"
                        onClick={(e) => { e.stopPropagation(); openDetail(r.id); }}
                      >
                        查看
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="feedback-form">
          {submitError ? <div className="feedback-error">{submitError}</div> : null}
          <div className="feedback-field">
            <label className="feedback-label">标题 <span className="fb-req">*</span></label>
            <input className="feedback-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="简要描述问题或建议" />
          </div>
          <div className="feedback-field-row">
            <div className="feedback-field">
              <label className="feedback-label">分类</label>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {FEEDBACK_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="feedback-field">
              <label className="feedback-label">优先级</label>
              <select value={priority} onChange={(e) => setPriority(e.target.value)}>
                {FEEDBACK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
          </div>
          <div className="feedback-field">
            <label className="feedback-label">详细描述 <span className="fb-req">*</span></label>
            <textarea
              className="feedback-textarea"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="请描述遇到的问题或建议；可在下方粘贴截图或添加附件"
              rows={8}
            />
          </div>
          <div className="feedback-field">
            <label className="feedback-label">附件 / 截图（可在此处直接 Ctrl+V 粘贴截图，单文件 ≤20MB）</label>
            <div className="feedback-paste-zone" onPaste={handlePaste}>
              <input
                type="file"
                multiple
                id="fb-file-input"
                style={{ display: 'none' }}
                onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ''; }}
              />
              <button type="button" className="fb-btn fb-btn-ghost" onClick={() => document.getElementById('fb-file-input')?.click()}>
                选择文件
              </button>
              <span className="feedback-paste-hint">或将截图 / 文件粘贴到此处</span>
            </div>
            {pending.length > 0 ? (
              <div className="feedback-attachments">
                {pending.map((p, idx) => (
                  <div className="feedback-attachment-item" key={idx}>
                    {p.previewUrl ? <img className="feedback-thumb" src={p.previewUrl} alt={p.file.name} /> : <span className="feedback-file-icon">📄</span>}
                    <div className="feedback-att-info">
                      <div className="feedback-att-name">{p.file.name}</div>
                      <div className="feedback-att-size">{formatBytes(p.file.size)}</div>
                    </div>
                    <button className="fb-btn fb-btn-ghost" onClick={() => removePending(idx)}>移除</button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
          <div className="feedback-form-actions">
            <button className="fb-btn fb-btn-primary" onClick={submit} disabled={busy}>
              {busy ? '提交中…' : '提交反馈'}
            </button>
          </div>
        </div>
      )}

      {selected ? (
        <div className="feedback-modal" onClick={closeDetail}>
          <div className="feedback-panel" onClick={(e) => e.stopPropagation()}>
            <div className="feedback-panel-head">
              <div className="feedback-panel-title">
                <span className="fb-mono">{selected.id}</span>
                <span className={`feedback-badge feedback-status-${FEEDBACK_STATUS_COLORS[selected.status]}`}>
                  {FEEDBACK_STATUS_LABELS[selected.status]}
                </span>
              </div>
              <button className="feedback-close" onClick={closeDetail}>×</button>
            </div>
            <div className="feedback-panel-body">
              <h3>{selected.title}</h3>
              <div className="feedback-meta">
                <div className="feedback-kv"><span>分类</span><b>{selected.category}</b></div>
                <div className="feedback-kv"><span>优先级</span><b>{selected.priority}</b></div>
                <div className="feedback-kv"><span>提交人</span><b>{selected.createdByDisplay || selected.createdBy}</b></div>
                <div className="feedback-kv"><span>版本</span><b>{selected.edition}</b></div>
                <div className="feedback-kv"><span>设备</span><b>{selected.device}</b></div>
                <div className="feedback-kv"><span>提交时间</span><b>{formatDateTime(selected.createdAt)}</b></div>
                <div className="feedback-kv"><span>更新时间</span><b>{formatDateTime(selected.updatedAt)}</b></div>
                {selected.processedBy ? (
                  <div className="feedback-kv"><span>处理人</span><b>{selected.processedByDisplay || selected.processedBy}</b></div>
                ) : null}
              </div>

              <div className="feedback-section">
                <div className="feedback-section-title">详细描述</div>
                <div className="feedback-desc">{selected.description}</div>
              </div>

              {selected.attachments?.length ? (
                <div className="feedback-section">
                  <div className="feedback-section-title">附件（{selected.attachments.length}）</div>
                  <div className="feedback-attachments">
                    {selected.attachments.map((att) => (
                      <div className="feedback-attachment-item" key={att.storedName}>
                        {fileIsImage(att.name) ? (
                          imageCache[att.storedName]
                            ? <img className="feedback-thumb" src={imageCache[att.storedName]} alt={att.name} />
                            : <span className="feedback-file-icon">🖼️</span>
                        ) : <span className="feedback-file-icon">📄</span>}
                        <div className="feedback-att-info">
                          <div className="feedback-att-name">{att.name}</div>
                          <div className="feedback-att-size">{formatBytes(att.size)}</div>
                        </div>
                        <button
                          className="fb-btn fb-btn-ghost"
                          onClick={() => att.fullPath && api.app.openPath(att.fullPath)}
                        >
                          打开
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {selected.decision === 'rejected' || selected.status === 'rejected' ? (
                <div className="feedback-section">
                  <div className="feedback-section-title">拒绝理由</div>
                  <div className="feedback-desc fb-reject">{selected.rejectReason || '（未填写）'}</div>
                </div>
              ) : null}

              {(selected.processingNote || selected.actionPlan || isManager) && selected.status !== 'rejected' ? (
                <div className="feedback-section">
                  <div className="feedback-section-title">处理信息</div>
                  {isManager ? (
                    <>
                      <div className="feedback-field">
                        <label className="feedback-label">处理意见</label>
                        <textarea
                          className="feedback-textarea"
                          rows={3}
                          value={processingNote}
                          onChange={(e) => setProcessingNote(e.target.value)}
                          placeholder="填写处理意见"
                        />
                      </div>
                      <div className="feedback-field">
                        <label className="feedback-label">推进计划</label>
                        <textarea
                          className="feedback-textarea"
                          rows={3}
                          value={actionPlan}
                          onChange={(e) => setActionPlan(e.target.value)}
                          placeholder="填写推进计划 / 排期"
                        />
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="feedback-field">
                        <label className="feedback-label">处理意见</label>
                        <div className="feedback-desc">{selected.processingNote || '（暂无）'}</div>
                      </div>
                      <div className="feedback-field">
                        <label className="feedback-label">推进计划</label>
                        <div className="feedback-desc">{selected.actionPlan || '（暂无）'}</div>
                      </div>
                    </>
                  )}
                </div>
              ) : null}

              {isManager && selected.status === 'pending_review' ? (
                <div className="feedback-section">
                  <div className="feedback-section-title">受理决策</div>
                  <div className="feedback-field">
                    <label className="feedback-label">拒绝理由（选择「拒绝」时必填）</label>
                    <textarea
                      className="feedback-textarea"
                      rows={2}
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="若拒绝，请填写理由"
                    />
                  </div>
                </div>
              ) : null}

              <div className="feedback-section">
                <div className="feedback-section-title">处理时间线</div>
                <div className="feedback-timeline">
                  {(selected.statusHistory || []).slice().reverse().map((h, i) => (
                    <div className="feedback-timeline-item" key={i}>
                      <span className={`feedback-badge feedback-status-${FEEDBACK_STATUS_COLORS[h.status]}`}>
                        {FEEDBACK_STATUS_LABELS[h.status]}
                      </span>
                      <span className="feedback-timeline-note">{h.note}</span>
                      <span className="feedback-timeline-who">{h.byDisplay || h.by}</span>
                      <span className="feedback-timeline-at">{formatDateTime(h.at)}</span>
                    </div>
                  ))}
                </div>
              </div>

              {isManager ? (
                <div className="feedback-panel-actions">
                  <button className="fb-btn fb-btn-ghost" onClick={saveEdit} disabled={busy}>保存处理信息</button>
                  {actionsFor(selected.status).map((a) => (
                    <button
                      key={a.action}
                      className={`fb-btn fb-btn-${a.tone}`}
                      onClick={() => doAction(a.action)}
                      disabled={busy}
                    >
                      {a.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
