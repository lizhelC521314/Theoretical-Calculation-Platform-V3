const fs = require('node:fs');
const path = require('node:path');

/**
 * 登录偏好独立保存：不进入业务数据备份，也不随恢复出厂设置之外的操作传播。
 * Windows 密码由 Electron safeStorage（DPAPI）加密；本文件只接受和保存密文。
 */
function preferencesFile(userDataDir) {
  return path.join(userDataDir, 'login-preferences.json');
}

function readFile(userDataDir) {
  try {
    const value = JSON.parse(fs.readFileSync(preferencesFile(userDataDir), 'utf8'));
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
}

function writeFile(userDataDir, value) {
  fs.mkdirSync(userDataDir, { recursive: true });
  const file = preferencesFile(userDataDir);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function read(safeStorage, userDataDir) {
  const saved = readFile(userDataDir);
  const result = {
    rememberUsername: saved.rememberUsername === true,
    rememberPassword: false,
    username: saved.rememberUsername === true ? String(saved.username || '') : '',
    password: '',
  };
  if (saved.rememberPassword !== true || !saved.passwordCipher) return result;
  try {
    if (!safeStorage.isEncryptionAvailable()) return result;
    result.password = safeStorage.decryptString(Buffer.from(String(saved.passwordCipher), 'base64')).toString('utf8');
    result.rememberPassword = true;
    result.rememberUsername = true;
  } catch {
    // 系统密钥变化或密文损坏时不阻断登录，仅不再自动填充密码
  }
  return result;
}

function save(safeStorage, userDataDir, payload, username, password) {
  const rememberPassword = payload.rememberPassword === true;
  const rememberUsername = payload.rememberUsername === true || rememberPassword;
  const next = {
    rememberUsername,
    rememberPassword: false,
    username: rememberUsername ? String(username || '').trim() : '',
    passwordCipher: '',
  };
  let warning = '';
  if (rememberPassword) {
    if (safeStorage.isEncryptionAvailable()) {
      const cipher = safeStorage.encryptString(String(password || ''));
      next.passwordCipher = cipher.toString('base64');
      next.rememberPassword = true;
    } else {
      warning = '当前系统无法加密保存密码，本次仅记住账号';
    }
  }
  writeFile(userDataDir, next);
  return { passwordSaved: next.rememberPassword, warning };
}

module.exports = { read, save, preferencesFile };
