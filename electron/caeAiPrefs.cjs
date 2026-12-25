/**
 * CAE_AI 上次输入偏好：独立文件保存在 userData 下，
 * 不进入业务数据备份，下次启动软件时作为页面默认值。
 */
const fs = require('node:fs');
const path = require('node:path');

function prefsFile(userDataDir) {
  return path.join(userDataDir, 'cae-ai-prefs.json');
}

/** 读取偏好；文件不存在或损坏时返回空对象，不影响页面使用默认值 */
function read(userDataDir) {
  try {
    const value = JSON.parse(fs.readFileSync(prefsFile(userDataDir), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** 原子写入：先写临时文件再改名，避免异常退出留下半个 JSON */
function write(userDataDir, value) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    const file = prefsFile(userDataDir);
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value && typeof value === 'object' ? value : {}, null, 2), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || err) };
  }
}

module.exports = { read, write, prefsFile };
