import { useEffect, useState } from 'react';
import { api, type BackupFile, type CtrUser, type LicenseInfo } from '../api';
import { BRAND } from '../branding';
import { EDITION_LABEL, IS_STANDARD } from '../edition';
import {
  JOB_ROLES,
  JOB_ROLE_DUTY,
  isCaeLeader,
  resolveJobRole,
  type JobRole,
} from '../roles';
import {
  FMEA_CLEARANCES,
  FMEA_ROLE_META,
  FMEA_ROLES,
  resolveClearance,
  resolveFmeaRole,
  type FmeaClearance,
  type FmeaRole,
} from '../report/fmeaPermissions';

export function SettingsPage({ user, onForceLogout }: { user: CtrUser; onForceLogout: () => void }) {
  const [lic, setLic] = useState<LicenseInfo | null>(null);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [appInfo, setAppInfo] = useState<{ version: string; dataDir: string } | null>(null);

  // 本地数据备份
  const [backups, setBackups] = useState<BackupFile[]>([]);
  const [backupBusy, setBackupBusy] = useState(false);
  const [backupMsg, setBackupMsg] = useState('');

  // FMEA 权限（仅管理员可维护：角色 + 密级）
  const isAdmin = isCaeLeader(user);
  const [users, setUsers] = useState<CtrUser[]>([]);
  const [profiles, setProfiles] = useState<
    Record<string, { fmeaRole: FmeaRole; clearance: FmeaClearance; scopeText: string }>
  >({});
  const [profileBusy, setProfileBusy] = useState('');
  const [profileMsg, setProfileMsg] = useState('');

  // 账号管理（仅 CAE室主任 可维护：修改、角色分配、暂停、重置密码、删除）
  const [roleDraft, setRoleDraft] = useState<Record<string, JobRole>>({});
  const [nameDraft, setNameDraft] = useState<Record<string, string>>({});
  const [roleBusy, setRoleBusy] = useState('');
  const [roleMsg, setRoleMsg] = useState('');
  const [deleteBusy, setDeleteBusy] = useState('');
  const [statusBusy, setStatusBusy] = useState('');
  const [resetBusy, setResetBusy] = useState('');

  // 本人修改密码
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);
  const [pwdMsg, setPwdMsg] = useState('');

  const loadUsers = async () => {
    try {
      const list = await api.auth.list();
      setUsers(list || []);
      const next: Record<string, { fmeaRole: FmeaRole; clearance: FmeaClearance; scopeText: string }> = {};
      for (const u of list || []) {
        next[u.username] = {
          fmeaRole: resolveFmeaRole(u),
          clearance: resolveClearance(u),
          scopeText: (u.fmeaScopes || []).join('，'),
        };
      }
      setProfiles(next);
    } catch (e) {
      setProfileMsg(`读取用户列表失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // 管理员进入设置页时读取用户列表（非管理员不请求，也不渲染该卡片）
  useEffect(() => {
    if (isAdmin) loadUsers();
  }, [isAdmin]);

  const patchProfile = (
    username: string,
    patch: Partial<{ fmeaRole: FmeaRole; clearance: FmeaClearance; scopeText: string }>,
  ) =>
    setProfiles((prev) => ({
      ...prev,
      [username]: {
        ...(prev[username] ?? { fmeaRole: '分析师', clearance: '内部', scopeText: '' }),
        ...patch,
      },
    }));

  const saveProfile = async (username: string) => {
    const p = profiles[username];
    if (!p) return;
    setProfileBusy(username);
    setProfileMsg('');
    try {
      const res = await api.auth.updateFmeaProfile({
        username,
        fmeaRole: p.fmeaRole,
        clearance: p.clearance,
        // 项目 / 产线范围：中英文逗号、分号、空白都可作分隔符
        fmeaScopes: p.scopeText
          .split(/[,，;；\s]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setProfileMsg(res.ok ? `已保存「${username}」的角色、密级与项目范围` : res.message || '保存失败');
      if (res.ok) await loadUsers();
    } catch (e) {
      setProfileMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setProfileBusy('');
    }
  };

  /** 需要重新登录时的统一提示：改的是自己则立即退出 */
  const handleRelogin = (username: string, message: string) => {
    if (username.toLowerCase() === user.username.toLowerCase()) {
      window.alert(`${message}\n请重新登录。`);
      onForceLogout();
      return;
    }
    setRoleMsg(message);
  };

  /** 保存用户信息与岗位角色（仅 CAE室主任） */
  const saveUser = async (u: CtrUser) => {
    const jobRole = roleDraft[u.username] ?? resolveJobRole(u);
    const displayName = (nameDraft[u.username] ?? u.displayName).trim();
    setRoleBusy(u.username);
    setRoleMsg('');
    try {
      const res = await api.auth.updateUser({ username: u.username, displayName, jobRole });
      if (res.ok) {
        await loadUsers();
        setRoleDraft((prev) => {
          const next = { ...prev };
          delete next[u.username];
          return next;
        });
        setNameDraft((prev) => {
          const next = { ...prev };
          delete next[u.username];
          return next;
        });
        handleRelogin(u.username, `已保存「${u.username}」的修改，该账号需重新登录后生效`);
      } else {
        setRoleMsg(res.message || '保存失败');
      }
    } catch (e) {
      setRoleMsg(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRoleBusy('');
    }
  };

  /** 暂停 / 启用账号（仅 CAE室主任） */
  const toggleStatus = async (u: CtrUser) => {
    const next = !u.suspended;
    if (next && !window.confirm(`确定暂停账号「${u.displayName}（${u.username}）」？暂停后该账号无法登录。`)) {
      return;
    }
    setStatusBusy(u.username);
    setRoleMsg('');
    try {
      const res = await api.auth.setUserStatus({ username: u.username, suspended: next });
      if (res.ok) {
        await loadUsers();
        setRoleMsg(next ? `已暂停「${u.username}」，该账号需重新登录时将无法登录` : `已启用「${u.username}」`);
      } else {
        setRoleMsg(res.message || '操作失败');
      }
    } catch (e) {
      setRoleMsg(`操作失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setStatusBusy('');
    }
  };

  /** 重置指定账号密码（仅 CAE室主任） */
  const resetPassword = async (u: CtrUser) => {
    const pwd = window.prompt(`为「${u.displayName}（${u.username}）」设置新密码（至少 6 位）：`);
    if (pwd === null) return;
    setResetBusy(u.username);
    setRoleMsg('');
    try {
      const res = await api.auth.adminResetPassword({ username: u.username, newPassword: pwd });
      if (res.ok) {
        if (u.username.toLowerCase() === user.username.toLowerCase()) {
          window.alert('密码已重置，请重新登录。');
          onForceLogout();
          return;
        }
        setRoleMsg(`已重置「${u.username}」的密码，该账号需重新登录`);
      } else {
        setRoleMsg(res.message || '重置失败');
      }
    } catch (e) {
      setRoleMsg(`重置失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setResetBusy('');
    }
  };

  /** 删除账号（仅 CAE室主任）：历史操作信息保留 */
  const deleteUser = async (u: CtrUser) => {
    const ok = window.confirm(
      `确定删除账号「${u.displayName}（${u.username}）」？\n\n删除后该账号无法登录，与用户名绑定的历史操作信息保留。`,
    );
    if (!ok) return;
    setDeleteBusy(u.username);
    setRoleMsg('');
    try {
      const res = await api.auth.deleteUser({ username: u.username });
      if (res.ok) {
        setRoleMsg(res.message || `已删除「${u.username}」`);
        await loadUsers();
      } else {
        setRoleMsg(res.message || '删除失败');
      }
    } catch (e) {
      setRoleMsg(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDeleteBusy('');
    }
  };

  /** 本人修改密码：成功后必须重新登录 */
  const changeOwnPassword = async () => {
    if (!oldPassword) {
      setPwdMsg('请输入原密码');
      return;
    }
    if (newPassword.length < 6) {
      setPwdMsg('新密码至少 6 个字符');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdMsg('两次输入的新密码不一致');
      return;
    }
    setPwdBusy(true);
    setPwdMsg('');
    try {
      const res = await api.auth.changePassword({ oldPassword, newPassword });
      if (res.ok) {
        window.alert('密码已修改，请重新登录。');
        onForceLogout();
      } else {
        setPwdMsg(res.message || '修改失败');
      }
    } catch (e) {
      setPwdMsg(`修改失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPwdBusy(false);
    }
  };

  const loadBackups = async () => {
    try {
      const res = await api.maintenance.backups();
      setBackups(res.files || []);
    } catch (e) {
      setBackupMsg(`读取备份列表失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  useEffect(() => {
    loadBackups();
  }, []);

  const backupNow = async () => {
    setBackupBusy(true);
    setBackupMsg('');
    try {
      const res = await api.maintenance.backupNow();
      setBackupMsg(res.ok ? '备份完成' : res.message || '备份失败');
      await loadBackups();
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreBackup = async (name: string) => {
    if (!window.confirm(`确定用「${name}」覆盖当前数据？\n恢复前会自动备份当前数据，恢复后需重启软件。`)) return;
    setBackupBusy(true);
    setBackupMsg('');
    try {
      const res = await api.maintenance.restore(name);
      setBackupMsg(res.ok ? res.message || '恢复完成，请重启软件' : res.message || '恢复失败');
      await loadBackups();
    } finally {
      setBackupBusy(false);
    }
  };

  const sizeText = (n: number) =>
    n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

  // 审批服务端（李华东电脑）状态
  const [approvalStatus, setApprovalStatus] = useState<{
    enabled: boolean;
    port: number;
    isApprovalAdmin: boolean;
    serverRunning: boolean;
    ips: string[];
    clientHost: string;
    clientPort: string;
    /** 解密账号默认 IP（用于「恢复默认」） */
    defaultHost: string;
    tokenTtlMin: number;
  } | null>(null);
  const [serverMsg, setServerMsg] = useState('');

  // 审批客户端（标准版导出方）配置
  const [clientHost, setClientHost] = useState('');
  const [clientPort, setClientPort] = useState('39125');
  const [clientMsg, setClientMsg] = useState('');
  const [testing, setTesting] = useState(false);

  // 手动解密
  const [manualToken, setManualToken] = useState('');
  const [decMsg, setDecMsg] = useState('');
  const [decrypting, setDecrypting] = useState(false);

  // 待办审批（李华东电脑）
  const [pending, setPending] = useState<
    { requestId: string; fileName: string; operator: string; createdAt: number }[]
  >([]);
  const [pendingRefresh, setPendingRefresh] = useState(0);

  useEffect(() => {
    api.license.info().then(setLic);
    api.app.info().then(setAppInfo);
    if (IS_STANDARD) {
      api.approval.status(user.username).then((s) => {
        setApprovalStatus(s);
        setClientHost(s.clientHost);
        setClientPort(String(s.clientPort || 39125));
      });
    }
  }, [user.username]);

  useEffect(() => {
    if (IS_STANDARD && approvalStatus?.isApprovalAdmin && approvalStatus.serverRunning) {
      api.approval.listPending().then(setPending).catch(() => {});
    }
  }, [pendingRefresh, approvalStatus?.serverRunning, approvalStatus?.isApprovalAdmin]);

  // 审批服务允许访问的网段
  const [cidrText, setCidrText] = useState('');
  const [cidrMsg, setCidrMsg] = useState('');

  useEffect(() => {
    api.approval
      .getServerConfig()
      .then((res) => {
        if (res.ok) setCidrText(res.allowedCidrs || res.effectiveCidrs.join(','));
      })
      .catch(() => {});
  }, []);

  const saveCidrs = async () => {
    setCidrMsg('');
    const res = await api.approval.setAllowedCidrs({ cidrs: cidrText });
    if (res.ok) {
      setCidrText((res.cidrs || []).join(','));
      setCidrMsg(`已保存并生效：${(res.cidrs || []).join(', ')}`);
    } else {
      setCidrMsg(res.message || '保存失败');
    }
  };

  // 审批服务运行期间每 3 秒自动刷新待办，李华东无需手动点「刷新待办」
  useEffect(() => {
    if (!IS_STANDARD || !approvalStatus?.isApprovalAdmin || !approvalStatus?.serverRunning) return;
    const timer = window.setInterval(() => {
      api.approval.listPending().then(setPending).catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [approvalStatus?.isApprovalAdmin, approvalStatus?.serverRunning]);

  const activate = async () => {
    const res = await api.license.activate(code);
    setMsg(res.ok ? '授权成功' : res.message ?? '授权失败');
    if (res.ok) api.license.info().then(setLic);
  };

  const startServer = async () => {
    setServerMsg('启动中...');
    const res = await api.approval.startServer();
    if (res.ok) {
      setServerMsg(`审批服务已启动（端口 ${res.port}）。局域网 IP：${res.ips?.join(', ') ?? '—'}`);
      api.approval.status(user.username).then(setApprovalStatus);
      setPendingRefresh((v) => v + 1);
    } else {
      setServerMsg(res.message ?? '审批服务启动失败');
    }
  };

  const stopServer = async () => {
    const res = await api.approval.stopServer();
    setServerMsg(res.ok ? '审批服务已停止' : (res.message ?? '停止失败'));
    api.approval.status(user.username).then(setApprovalStatus);
  };

  const saveClient = async () => {
    if (!clientHost.trim()) {
      setClientMsg('审批服务 IP 不能为空');
      return;
    }
    const res = await api.approval.saveClientConfig({ hostname: clientHost.trim(), port: Number(clientPort) });
    setClientMsg(res.ok ? '审批服务地址已保存' : (res.message ?? '保存失败'));
  };

  /** 测试与李华东审批服务的连通性（不影响已保存配置） */
  const testConnection = async () => {
    if (!clientHost.trim()) {
      setClientMsg('请先填写李华东电脑的 IP 地址');
      return;
    }
    setTesting(true);
    setClientMsg('正在测试连接…');
    try {
      const res = await api.approval.testConnection({ hostname: clientHost.trim(), port: Number(clientPort) });
      setClientMsg(res.message ?? (res.ok ? '连接成功' : '连接失败'));
    } catch (e) {
      setClientMsg(`测试失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setTesting(false);
    }
  };

  const doDecrypt = async () => {
    if (!manualToken.trim()) {
      setDecMsg('请输入解密令牌');
      return;
    }
    setDecrypting(true);
    setDecMsg('');
    try {
      const res = await api.approval.decryptWithToken({ token: manualToken.trim() });
      if (res.ok) {
        setDecMsg(`已解密：${res.filePath}`);
        setManualToken('');
      } else if (!res.canceled) {
        setDecMsg(res.message ?? '解密失败');
      }
    } catch (e) {
      setDecMsg(`解密失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setDecrypting(false);
    }
  };

  const resolveRequest = async (requestId: string, action: 'approve' | 'reject') => {
    const res = await api.approval.resolve({ requestId, action });
    if (res.ok) {
      setPending((list) => list.filter((r) => r.requestId !== requestId));
      setPendingRefresh((v) => v + 1);
    }
  };

  return (
    <div className="page-a">
      <div className="page-scroll">
      <div className="settings-page">
      <section className="settings-card">
        <h3>当前用户</h3>
        <div className="kv">
          <span>用户名</span>
          <b>{user.username}</b>
        </div>
        <div className="kv">
          <span>姓名</span>
          <b>{user.displayName}</b>
        </div>
        <div className="kv">
          <span>岗位角色</span>
          <b>{resolveJobRole(user)}</b>
        </div>
        <div className="kv">
          <span>FMEA 角色</span>
          <b>{resolveFmeaRole(user)}</b>
        </div>
        <div className="kv">
          <span>密级</span>
          <b>{resolveClearance(user)}</b>
        </div>
        <p className="settings-hint">{FMEA_ROLE_META[resolveFmeaRole(user)].duty}</p>
        {IS_STANDARD && approvalStatus?.isApprovalAdmin && (
          <p className="settings-hint">您是审批人（李华东），可在本页启动审批服务并处理待办请求。</p>
        )}
      </section>

      {isAdmin && (
        <section className="settings-card">
          <h3>FMEA 权限</h3>
          <p className="settings-hint">
            按《FMEA 库建立策略》第 9 章分配：角色决定能否新增 / 编辑 / 流转，密级决定可查看与可导出的最高等级，
            项目 / 产线范围决定只能看到与操作哪些项目下的条目（留空 = 全库；未填关联项目的通用条目不受范围限制）。
            未单独设置的账号按管理员 → 库管理员 / 机密、工程师 → 分析师 / 内部推导。
          </p>
          {users.length === 0 ? (
            <p className="settings-hint">暂无用户</p>
          ) : (
            users.map((u) => {
              const p = profiles[u.username] ?? {
                fmeaRole: resolveFmeaRole(u),
                clearance: resolveClearance(u),
                scopeText: (u.fmeaScopes || []).join('，'),
              };
              return (
                <div className="fmea-perm-row" key={u.username}>
                  <span className="fmea-perm-user" title={u.username}>
                    {u.displayName}
                    <span className="small muted">（{u.username}）</span>
                  </span>
                  <select
                    className="tu-project"
                    value={p.fmeaRole}
                    title={FMEA_ROLE_META[p.fmeaRole].duty}
                    onChange={(e) => patchProfile(u.username, { fmeaRole: e.target.value as FmeaRole })}
                  >
                    {FMEA_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <select
                    className="tu-project"
                    value={p.clearance}
                    title={`可访问的最高密级：${p.clearance}`}
                    onChange={(e) => patchProfile(u.username, { clearance: e.target.value as FmeaClearance })}
                  >
                    {FMEA_CLEARANCES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <input
                    className="tu-project"
                    value={p.scopeText}
                    placeholder="项目/产线范围，逗号分隔（留空=全库）"
                    title="按条目的「关联项目 / 型号 / 产线」字段包含匹配；留空表示不限范围"
                    onChange={(e) => patchProfile(u.username, { scopeText: e.target.value })}
                  />
                  <button
                    className="btn-primary sm"
                    onClick={() => saveProfile(u.username)}
                    disabled={profileBusy === u.username}
                  >
                    {profileBusy === u.username ? '保存中…' : '保存'}
                  </button>
                </div>
              );
            })
          )}
          {profileMsg && <div className="license-msg">{profileMsg}</div>}
        </section>
      )}

      {isAdmin && (
        <section className="settings-card">
          <h3>账号与岗位角色</h3>
          <p className="settings-hint">
            CAE室主任拥有全部权限，并负责所有账号的删除、暂停、修改与角色分配；
            其余人员只能注册账号并修改自己的密码。任何用户信息或密码修改后，该账号必须退出并重新登录。
          </p>
          <p className="settings-hint">
            岗位角色决定可访问的功能：产品工程师可提交任务需求；CAE工程师可处理任务管理；
            技术部长、技术总工为标准版本权限。至少保留一个 CAE室主任。
          </p>
          {users.length === 0 ? (
            <p className="settings-hint">暂无用户</p>
          ) : (
            users.map((u) => {
              const cur = roleDraft[u.username] ?? resolveJobRole(u);
              return (
                <div className="fmea-perm-row" key={u.username} style={{ flexWrap: 'wrap' }}>
                  <span className="fmea-perm-user" title={u.username}>
                    {u.displayName}
                    <span className="small muted">（{u.username}）</span>
                    {u.suspended && (
                      <span className="small" style={{ color: '#c43434', marginLeft: 6 }}>
                        已暂停
                      </span>
                    )}
                  </span>
                  <input
                    className="tu-project"
                    value={nameDraft[u.username] ?? u.displayName}
                    placeholder="姓名"
                    title="姓名（显示名）"
                    onChange={(e) =>
                      setNameDraft((prev) => ({ ...prev, [u.username]: e.target.value }))
                    }
                  />
                  <select
                    className="tu-project"
                    value={cur}
                    title={JOB_ROLE_DUTY[cur]}
                    onChange={(e) =>
                      setRoleDraft((prev) => ({ ...prev, [u.username]: e.target.value as JobRole }))
                    }
                  >
                    {JOB_ROLES.map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  <button
                    className="btn-primary sm"
                    onClick={() => saveUser(u)}
                    disabled={roleBusy === u.username}
                  >
                    {roleBusy === u.username ? '保存中…' : '保存'}
                  </button>
                  <button
                    className="btn-secondary sm"
                    onClick={() => toggleStatus(u)}
                    disabled={statusBusy === u.username || u.username === user.username}
                    title={u.username === user.username ? '不能暂停当前登录账号' : '暂停 / 启用账号'}
                  >
                    {statusBusy === u.username ? '处理中…' : u.suspended ? '启用' : '暂停'}
                  </button>
                  <button
                    className="btn-secondary sm"
                    onClick={() => resetPassword(u)}
                    disabled={resetBusy === u.username}
                  >
                    {resetBusy === u.username ? '重置中…' : '重置密码'}
                  </button>
                  <button
                    className="btn-danger sm"
                    onClick={() => deleteUser(u)}
                    disabled={deleteBusy === u.username || u.username === user.username}
                    title={u.username === user.username ? '不能删除当前登录账号' : '删除账号（历史操作信息保留）'}
                  >
                    {deleteBusy === u.username ? '删除中…' : '删除'}
                  </button>
                </div>
              );
            })
          )}
          {roleMsg && <div className="license-msg">{roleMsg}</div>}
        </section>
      )}

      <section className="settings-card">
        <h3>修改密码</h3>
        <p className="settings-hint">修改成功后需要重新登录；新密码至少 6 位。</p>
        <div className="license-form">
          <input
            type="password"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            placeholder="原密码"
            autoComplete="current-password"
          />
          <input
            type="password"
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="新密码（至少 6 位）"
            autoComplete="new-password"
          />
          <input
            type="password"
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="确认新密码"
            autoComplete="new-password"
          />
          <button className="btn-primary sm" onClick={changeOwnPassword} disabled={pwdBusy}>
            {pwdBusy ? '提交中…' : '修改密码'}
          </button>
        </div>
        {pwdMsg && <div className="license-msg">{pwdMsg}</div>}
      </section>
      <section className="settings-card">
        <h3>软件授权</h3>
        <div className="kv">
          <span>状态</span>
          <b className={lic?.activated ? 'ok' : 'warn'}>
            {lic?.activated ? '已授权' : '未授权（试用模式）'}
          </b>
        </div>
        <div className="kv">
          <span>机器码</span>
          <b className="mono">{lic?.machineCode ?? '读取中…'}</b>
        </div>
        {!lic?.activated && (
          <div className="license-form">
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="请输入授权码" />
            <button className="btn-primary sm" onClick={activate}>
              激活
            </button>
          </div>
        )}
        {msg && <div className="license-msg">{msg}</div>}
      </section>

      <section className="settings-card">
        <h3>数据备份</h3>
        <p className="settings-hint">
          每天首次启动自动备份一次本地数据，保留最近 7 天；恢复前会先自动备份当前数据。
        </p>
        <div style={{ display: 'flex', gap: 8, margin: '8px 0' }}>
          <button className="btn-primary sm" onClick={backupNow} disabled={backupBusy}>
            {backupBusy ? '处理中…' : '立即备份'}
          </button>
          <button className="btn-link" onClick={loadBackups} disabled={backupBusy}>
            刷新列表
          </button>
        </div>
        {backups.length === 0 ? (
          <p className="settings-hint">暂无备份文件</p>
        ) : (
          <div style={{ maxHeight: 220, overflowY: 'auto' }}>
            {backups.map((b) => (
              <div
                key={b.name}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '5px 0',
                  borderBottom: '1px solid rgba(0,0,0,0.06)',
                }}
              >
                <span className="mono" style={{ flex: 1, fontSize: 12 }}>{b.name}</span>
                <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {sizeText(b.size)} · {new Date(b.mtime).toLocaleString('zh-CN')}
                </span>
                <button className="btn-link" onClick={() => restoreBackup(b.name)} disabled={backupBusy}>
                  恢复
                </button>
              </div>
            ))}
          </div>
        )}
        {backupMsg && <div className="license-msg">{backupMsg}</div>}
      </section>

      {IS_STANDARD && (
        <>
          {/* 审批服务端（仅解密账号李华东可见） */}
          {(!approvalStatus || approvalStatus.isApprovalAdmin) && (
          <section className="settings-card">
            <h3>审批服务（解密端）</h3>
            <div className="kv">
              <span>审批人身份</span>
              <b className={approvalStatus?.isApprovalAdmin ? 'ok' : 'warn'}>
                {approvalStatus?.isApprovalAdmin ? '是（李华东）' : '否，您是普通导出用户'}
              </b>
            </div>
            <div className="kv">
              <span>当前状态</span>
              <b className={approvalStatus?.serverRunning ? 'ok' : 'warn'}>
                {approvalStatus?.serverRunning ? '运行中' : '未启动'}
              </b>
            </div>
            {approvalStatus?.serverRunning && approvalStatus.ips.length > 0 && (
              <div className="kv">
                <span>局域网 IP</span>
                <b className="mono small">{approvalStatus.ips.join(' / ')}</b>
              </div>
            )}
            <div className="kv">
              <span>端口</span>
              <b className="mono">{approvalStatus?.port ?? 39125}</b>
            </div>
            <div className="kv">
              <span>令牌有效期</span>
              <b>{approvalStatus?.tokenTtlMin ?? 5} 分钟</b>
            </div>
            <div className="license-form">
              <input
                value={cidrText}
                onChange={(e) => setCidrText(e.target.value)}
                placeholder="10.1.1.0/24,10.1.2.0/24"
              />
              <button className="btn-secondary sm" onClick={saveCidrs}>
                保存网段
              </button>
            </div>
            <p className="settings-hint">
              仅这些网段的电脑可访问审批服务，多个网段用逗号分隔；保存后立即生效，也会在下次启动时自动套用。
            </p>
            {cidrMsg && <div className="license-msg">{cidrMsg}</div>}
            <div className="license-form">
              {!approvalStatus?.serverRunning ? (
                <button className="btn-primary sm" onClick={startServer}>
                  启动审批服务
                </button>
              ) : (
                <button className="btn-primary sm" onClick={stopServer}>
                  停止审批服务
                </button>
              )}
              {approvalStatus?.serverRunning && (
                <button className="btn-secondary sm" onClick={() => setPendingRefresh((v) => v + 1)}>
                  刷新待办
                </button>
              )}
            </div>
            {serverMsg && <div className="license-msg">{serverMsg}</div>}
            {approvalStatus?.serverRunning && (
              <>
                <h4 style={{ marginTop: 18 }}>待办审批（{pending.length}）</h4>
                {pending.length === 0 ? (
                  <p className="settings-hint">当前没有待审批的导出请求。</p>
                ) : (
                  <table className="kv-table">
                    <thead>
                      <tr>
                        <th>申请用户</th>
                        <th>文件</th>
                        <th>时间</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pending.map((p) => (
                        <tr key={p.requestId}>
                          <td>{p.operator}</td>
                          <td>{p.fileName}</td>
                          <td>{new Date(p.createdAt).toLocaleTimeString()}</td>
                          <td>
                            <button className="btn-primary sm" onClick={() => resolveRequest(p.requestId, 'approve')}>解密</button>
                            <button className="btn-danger sm" onClick={() => resolveRequest(p.requestId, 'reject')} style={{ marginLeft: 6 }}>拒绝</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </>
            )}
            {approvalStatus?.serverRunning && (
              <p className="settings-hint">
                服务监听本机所有网卡，导出方会主动连入（默认地址 {approvalStatus?.clientHost || '10.1.1.246'}:{approvalStatus?.clientPort || 39125}）。
                您无需配置各导出方的 IP。
              </p>
            )}
          </section>
          )}

          {/* 审批客户端（仅导出账号可见） */}
          {approvalStatus && !approvalStatus.isApprovalAdmin && (
          <section className="settings-card">
            <h3>审批客户端（导出方）</h3>
            <p className="settings-hint">
              导出时会向解密账号（李华东）的审批服务发送请求。默认地址已填为 10.1.1.246:39125，
              如无变更可直接使用。
            </p>
            <div className="license-form">
              <input
                value={clientHost}
                onChange={(e) => setClientHost(e.target.value)}
                placeholder="解密账号 IP（默认 10.1.1.246）"
              />
              <input
                value={clientPort}
                onChange={(e) => setClientPort(e.target.value.replace(/\D/g, ''))}
                placeholder="端口（默认 39125）"
              />
              <button className="btn-primary sm" onClick={saveClient}>
                保存配置
              </button>
              <button className="btn-secondary sm" onClick={testConnection} disabled={testing}>
                {testing ? '测试中…' : '测试连接'}
              </button>
              <button
                className="btn-link"
                onClick={() => {
                  setClientHost(approvalStatus?.defaultHost || '10.1.1.246');
                  setClientPort('39125');
                  setClientMsg('已恢复默认地址，记得点「保存配置」');
                }}
              >
                恢复默认
              </button>
            </div>
            {clientMsg && <div className="license-msg">{clientMsg}</div>}
            <p className="settings-hint">
              保存后建议先点「测试连接」，看到“连接成功”再导出。导出期间解密端需已启动审批服务。
            </p>
          </section>
          )}

          {/* 手动令牌解密（备选） */}
          <section className="settings-card">
            <h3>手动令牌解密</h3>
            <p className="settings-hint">
              如果您从李华东处直接拿到了解密令牌（而非通过软件导出流程），可以在此输入令牌解密 .ctre 文件。
            </p>
            <div className="license-form">
              <input
                value={manualToken}
                onChange={(e) => setManualToken(e.target.value)}
                placeholder="解密令牌"
              />
              <button className="btn-primary sm" onClick={doDecrypt} disabled={decrypting}>
                {decrypting ? '解密中…' : '选择文件并解密'}
              </button>
            </div>
            {decMsg && <div className="license-msg">{decMsg}</div>}
            <p className="settings-hint">令牌 5 分钟内有效，过期或被篡改的令牌无法解密。</p>
          </section>
        </>
      )}

      <section className="settings-card">
        <h3>关于</h3>
        <div className="kv">
          <span>产品名称</span>
          <b>{BRAND.productName}</b>
        </div>
        <div className="kv">
          <span>版本类型</span>
          <b>{EDITION_LABEL}</b>
        </div>
        <div className="kv">
          <span>版本</span>
          <b>{appInfo?.version ?? BRAND.version}</b>
        </div>
        <div className="kv">
          <span>公司</span>
          <b>{BRAND.companyName}</b>
        </div>
        <div className="kv">
          <span>数据目录</span>
          <b className="mono small">{appInfo?.dataDir ?? '—'}</b>
        </div>
        <p className="settings-hint">{BRAND.copyright}</p>
      </section>
      </div>
      </div>
    </div>
  );
}
