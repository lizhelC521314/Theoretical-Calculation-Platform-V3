import { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { api, type CtrUser } from '@app/api';
import { BRAND } from '../branding';
import { EDITION_LABEL, IS_MATERIAL_STANDARD } from '../edition';
import { resolveJobRole } from '../roles';
import { LoginPage } from '../pages/LoginPage';
import { clearUnsaved, isUnsaved, runSaveHandler } from '../unsaved';

const MaterialsImportPage = lazy(() =>
  import('../pages/MaterialsImportPage').then((m) => ({ default: m.MaterialsImportPage })),
);
const MaterialsSearchPage = lazy(() =>
  import('../pages/MaterialsSearchPage').then((m) => ({ default: m.MaterialsSearchPage })),
);
const FeedbackPage = lazy(() => import('../pages/FeedbackPage'));

type Page = 'materialImport' | 'materialSearch' | 'feedback';

const PAGE_TITLE: Record<Page, string> = {
  materialImport: '材料数据导入',
  materialSearch: '材料检索',
  feedback: '意见反馈',
};

export function MaterialApp() {
  const [user, setUser] = useState<CtrUser | null>(null);
  const [page, setPage] = useState<Page>('materialSearch');
  const [expanded, setExpanded] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(window.localStorage.getItem('ctr.sidebarWidth'));
    return Number.isFinite(saved) && saved >= 190 && saved <= 420 ? saved : 240;
  });
  const [exitPrompt, setExitPrompt] = useState<'logout' | 'close' | null>(null);
  const [exitBusy, setExitBusy] = useState(false);
  const [exitMsg, setExitMsg] = useState('');

  useEffect(() => {
    window.localStorage.setItem('ctr.sidebarWidth', String(sidebarWidth));
  }, [sidebarWidth]);

  useEffect(() => {
    window.document.title = `${BRAND.productName} - ${BRAND.companyShort}`;
  }, [user]);

  useEffect(() => {
    if (IS_MATERIAL_STANDARD && page === 'materialImport') setPage('materialSearch');
  }, [page]);

  useEffect(() => {
    const off = api.app.onCloseRequest(() => {
      api.app.replyClose('pending');
      if (!isUnsaved()) {
        api.app.replyClose('discard');
        return;
      }
      setExitMsg('');
      setExitPrompt('close');
    });
    return off;
  }, []);

  const handleSidebarResize = useCallback((event: ReactMouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = sidebarWidth;
    let pending = startWidth;
    let raf = 0;
    const flush = () => {
      raf = 0;
      setSidebarWidth(pending);
    };
    const onMove = (ev: MouseEvent) => {
      pending = Math.min(420, Math.max(190, startWidth + ev.clientX - startX));
      if (!raf) raf = window.requestAnimationFrame(flush);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (raf) {
        window.cancelAnimationFrame(raf);
        setSidebarWidth(pending);
      }
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }, [sidebarWidth]);

  const requestLogout = () => {
    if (exitBusy) return;
    if (!isUnsaved()) {
      clearUnsaved();
      setUser(null);
      return;
    }
    setExitMsg('');
    setExitPrompt('logout');
  };

  const handleSaveExit = async () => {
    if (exitBusy || !exitPrompt) return;
    const mode = exitPrompt;
    setExitBusy(true);
    setExitMsg('');
    const ok = await runSaveHandler();
    setExitBusy(false);
    if (!ok) {
      setExitMsg('保存失败，请检查错误提示后重试，或选择放弃修改。');
      return;
    }
    clearUnsaved();
    setExitPrompt(null);
    if (mode === 'logout') setUser(null);
    else void api.app.replyClose('save');
  };

  const handleDiscardExit = () => {
    if (exitBusy || !exitPrompt) return;
    const mode = exitPrompt;
    clearUnsaved();
    setExitPrompt(null);
    if (mode === 'logout') setUser(null);
    else void api.app.replyClose('discard');
  };

  const handleCancelExit = () => {
    if (exitBusy || !exitPrompt) return;
    const mode = exitPrompt;
    setExitPrompt(null);
    if (mode === 'close') void api.app.replyClose('cancel');
  };

  if (!user) {
    return (
      <LoginPage
        onLogin={setUser}
        content={{
          description: '面向材料研发、产品设计与 CAE 工程师的材料数据管理平台，集中管理工程塑料、超弹性、多孔与流体材料数据，为材料选型、性能分析与仿真计算提供统一、可追溯的数据依据。',
          points: [
            '材料数据统一导入、规范化存储与集中管理',
            '支持按材料类型、牌号与关键参数快速检索',
            '在线查看材料参数、性能曲线与原始数据文件',
          ],
        }}
      />
    );
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" style={{ width: sidebarWidth }}>
        <div className="sidebar-brand">
          <img src={BRAND.logoUrl} alt="LOGO" />
          <div className="sb-text">
            <div className="sb-company">{BRAND.companyShort}</div>
            <div className="sb-product">{BRAND.productShort}</div>
          </div>
        </div>
        <nav className="sidebar-nav">
          <div className="nav-group">
            <button
              className={`nav-item${page !== 'feedback' ? ' active' : ''}`}
              onClick={() => setExpanded(!expanded)}
            >
              <span className="nav-icon">◫</span>
              材料库
              <span className={`nav-chev${expanded ? ' open' : ''}`}>›</span>
            </button>
            {expanded && (
              <>
                {!IS_MATERIAL_STANDARD && (
                  <button
                    className={`nav-item nav-sub${page === 'materialImport' ? ' active' : ''}`}
                    onClick={() => setPage('materialImport')}
                  >
                    <span className="nav-icon">⇪</span>
                    材料数据导入
                  </button>
                )}
                <button
                  className={`nav-item nav-sub${page === 'materialSearch' ? ' active' : ''}`}
                  onClick={() => setPage('materialSearch')}
                >
                  <span className="nav-icon">🔍</span>
                  材料检索
                </button>
              </>
            )}
          </div>
          <button
            className={`nav-item${page === 'feedback' ? ' active' : ''}`}
            onClick={() => setPage('feedback')}
          >
            <span className="nav-icon">✉</span>
            意见反馈
          </button>
        </nav>
        <div className="sidebar-footer">
          <div className="sf-version">
            v{BRAND.version} · {EDITION_LABEL} · {__BUILD_TIME__.slice(0, 16).replace('T', ' ')}
          </div>
          <div className="sf-copy">{BRAND.companyName}</div>
        </div>
      </aside>
      <div className="sidebar-resizer" onMouseDown={handleSidebarResize} />
      <div className="main-area">
        <header className="topbar">
          <div className="topbar-title">{PAGE_TITLE[page]}</div>
          <div className="topbar-user">
            <span className="tu-name">{user.displayName || user.username}</span>
            <span className="tu-role">{resolveJobRole(user)}</span>
            <button className="btn-link" onClick={requestLogout}>退出登录</button>
          </div>
        </header>
        <main className="content content-inner-scroll">
          <Suspense fallback={<div className="page-loading">页面加载中…</div>}>
            {page === 'materialImport' && <MaterialsImportPage user={user} />}
            {page === 'materialSearch' && <MaterialsSearchPage user={user} />}
            {page === 'feedback' && <FeedbackPage user={user} />}
          </Suspense>
        </main>
      </div>
      {exitPrompt && (
        <div className="modal-overlay">
          <div className="modal approval-modal exit-modal">
            <h3>未保存的修改</h3>
            <p className="approval-hint">当前材料记录存在未保存的修改，是否保存后退出？</p>
            {exitMsg && <div className="license-msg error">{exitMsg}</div>}
            <div className="exit-actions">
              <button className="btn-primary sm" onClick={handleSaveExit} disabled={exitBusy}>
                {exitBusy ? '保存中…' : '保存并退出'}
              </button>
              <button className="btn-ghost sm" onClick={handleDiscardExit} disabled={exitBusy}>放弃修改</button>
              <button className="btn-ghost sm" onClick={handleCancelExit} disabled={exitBusy}>取消</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
