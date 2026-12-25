const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

let dataFile = '';
let data = { users: [] };

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
  };
}

/** 仅初始化账号视图；原文件中的其他字段原样保留，不创建备份或迁移业务数据。 */
function init(userDataDir) {
  fs.mkdirSync(userDataDir, { recursive: true });
  dataFile = path.join(userDataDir, 'ctr-data.json');
  let loaded = null;
  try {
    const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) loaded = parsed;
  } catch {
    // 文件不存在或损坏时从空账号列表开始，不移动或删除原文件。
  }
  data = loaded || { users: [] };
  if (!Array.isArray(data.users)) data = { ...data, users: [] };
}

function persist(nextData) {
  if (!dataFile) throw new Error('账号存储尚未初始化');
  const tmp = `${dataFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(nextData, null, 2), 'utf8');
  fs.renameSync(tmp, dataFile);
  data = nextData;
}

function register(payload = {}) {
  const username = String(payload.username || '').trim();
  const password = String(payload.password || '');
  const displayName = String(payload.displayName || username).trim();

  if (username.length < 3) return { ok: false, message: '用户名至少 3 个字符' };
  if (password.length < 6) return { ok: false, message: '密码至少 6 个字符' };
  if (data.users.some((user) => String(user.username || '').toLowerCase() === username.toLowerCase())) {
    return { ok: false, message: '该用户名已存在' };
  }

  const user = {
    id: crypto.randomUUID(),
    username,
    displayName,
    passwordHash: bcrypt.hashSync(password, 10),
    role: data.users.length === 0 ? 'admin' : 'engineer',
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
  };
  persist({ ...data, users: [...data.users, user] });
  return { ok: true, user: publicUser(user) };
}

function login(payload = {}) {
  const username = String(payload.username || '').trim();
  const password = String(payload.password || '');
  const user = data.users.find(
    (item) => String(item.username || '').toLowerCase() === username.toLowerCase(),
  );
  if (!user || !bcrypt.compareSync(password, user.passwordHash)) {
    return { ok: false, message: '用户名或密码错误' };
  }

  const updatedUser = { ...user, lastLoginAt: new Date().toISOString() };
  persist({
    ...data,
    users: data.users.map((item) => (item === user ? updatedUser : item)),
  });
  return { ok: true, user: publicUser(updatedUser) };
}

module.exports = { init, register, login, publicUser };
