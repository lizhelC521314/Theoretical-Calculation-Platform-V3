import { useEffect, useState } from 'react';
import { api, isDesktop, type CtrUser } from '@app/api';
import { JOB_ROLES, JOB_ROLE_DUTY, type JobRole } from '../roles';
import { BRAND } from '../branding';

interface Props {
  onLogin: (user: CtrUser) => void;
  content: {
    description: string;
    points: string[];
  };
}

/** 登录页：左侧品牌区，右侧账号登录 / 首次初始化管理员 */
export function LoginPage({ onLogin, content }: Props) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [rememberUsername, setRememberUsername] = useState(false);
  const [rememberPassword, setRememberPassword] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [jobRole, setJobRole] = useState<JobRole | ''>('');
  const [userCount, setUserCount] = useState(0);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  // 首次初始化必须创建 CAE室主任 账号，进入注册时将角色固定为该值
  useEffect(() => {
    if (mode !== 'register' || !isDesktop) return;
    api.auth.status().then((s) => {
      setUserCount(s.userCount);
      if (s.userCount === 0) setJobRole('CAE室主任');
    }).catch(() => setUserCount(1));
  }, [mode]);

  useEffect(() => {
    if (!isDesktop) return;
    let active = true;
    api.auth.remembered().then((saved) => {
      if (!active) return;
      setUsername(saved.username);
      setPassword(saved.password);
      setRememberUsername(saved.rememberUsername);
      setRememberPassword(saved.rememberPassword);
    }).catch(() => {
      // 偏好读取失败不影响正常登录
    });
    return () => { active = false; };
  }, []);

  const finishLogin = (result: Awaited<ReturnType<typeof api.auth.login>>) => {
    if (!result.ok || !result.user) {
      setMsg(result.message ?? '登录失败');
      return;
    }
    if (result.rememberWarning) window.alert(result.rememberWarning);
    onLogin(result.user);
  };

  const loginPayload = () => ({ username, password, rememberUsername, rememberPassword });

  const submit = async () => {
    setBusy(true);
    setMsg('');
    try {
      if (mode === 'register') {
        if (!jobRole) {
          setMsg('请选择岗位角色');
          return;
        }
        const reg = await api.auth.register({ username, password, displayName, jobRole });
        if (!reg.ok) {
          setMsg(reg.message ?? '注册失败');
          return;
        }
        const login = await api.auth.login(loginPayload());
        finishLogin(login);
        return;
      }
      const res = await api.auth.login(loginPayload());
      finishLogin(res);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-brand">
        <img className="brand-logo-lg" src={BRAND.logoUrl} alt="公司 LOGO" />
        <h1>{BRAND.companyName}</h1>
        <h2>{BRAND.productName}</h2>
        <p className="brand-desc">{content.description}</p>
        <ul className="brand-points">
          {content.points.map((point) => <li key={point}>{point}</li>)}
        </ul>
        {BRAND.logoIsPlaceholder && (
          <div className="brand-placeholder-note">当前 LOGO 与公司名称为占位内容，交付前替换 src/branding.ts 与 public/logo.svg</div>
        )}
      </div>

      <div className="login-panel">
        <div className="login-card">
          <h3>{mode === 'login' ? '用户登录' : '创建账号'}</h3>
          <p className="login-sub">
            {mode === 'login'
              ? '请使用公司分配的账号登录'
              : userCount === 0
                ? '首次使用请创建 CAE室主任 账号（密码至少 6 位）'
                : '请选择岗位角色后创建账号（密码至少 6 位）'}
          </p>

          <label className="field">
            <span>用户名</span>
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="用户名"
              autoComplete="username"
              autoFocus
            />
          </label>
          {mode === 'register' && (
            <label className="field">
              <span>姓名</span>
              <input
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="真实姓名（用于账号显示）"
              />
            </label>
          )}
          {mode === 'register' && (
            <label className="field">
              <span>岗位角色 *</span>
              <select
                value={jobRole}
                disabled={userCount === 0}
                onChange={(e) => setJobRole(e.target.value as JobRole)}
              >
                <option value="">请选择岗位角色</option>
                {JOB_ROLES.map((role) => (
                  <option key={role} value={role}>{role}</option>
                ))}
              </select>
            </label>
          )}
          {mode === 'register' && (
            <div className="login-remember-note">
              {userCount === 0
                ? '首次初始化固定创建 CAE室主任 账号（拥有全部权限）'
                : jobRole
                  ? `权限说明：${JOB_ROLE_DUTY[jobRole]}`
                  : '角色决定可访问的模块，注册后由 CAE室主任 在设置页调整'}
            </div>
          )}
          <label className="field">
            <span>密码</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="密码"
              autoComplete="current-password"
              onKeyDown={(e) => e.key === 'Enter' && submit()}
            />
          </label>

          {mode === 'login' && isDesktop && (
            <div className="login-remember" aria-label="登录偏好">
              <label>
                <input
                  type="checkbox"
                  checked={rememberUsername}
                  onChange={(e) => {
                    setRememberUsername(e.target.checked);
                    if (!e.target.checked) setRememberPassword(false);
                  }}
                />
                <span>记住账号</span>
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={rememberPassword}
                  onChange={(e) => {
                    setRememberPassword(e.target.checked);
                    if (e.target.checked) setRememberUsername(true);
                  }}
                />
                <span>记住密码</span>
              </label>
            </div>
          )}
          {mode === 'login' && isDesktop && rememberPassword && (
            <div className="login-remember-note">密码由 Windows 加密保存在本机，仅自动填充，不会自动登录</div>
          )}

          {msg && <div className="login-error">{msg}</div>}
          {!isDesktop && (
            <div className="login-hint">浏览器调试模式：demo / 123456</div>
          )}

          <button className="btn-primary" onClick={submit} disabled={busy}>
            {busy ? '处理中…' : mode === 'login' ? '登录' : '创建并登录'}
          </button>

          <button
            className="btn-link"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setMsg('');
            }}
          >
            {mode === 'login' ? '首次使用，创建管理员账号' : '已有账号，返回登录'}
          </button>

          <div className="login-footer">{BRAND.copyright}</div>
        </div>
      </div>
    </div>
  );
}
