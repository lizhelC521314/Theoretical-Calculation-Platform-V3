import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const loginRemember = require('../electron/loginRemember.cjs') as {
  read: (safeStorage: unknown, dir: string) => {
    username: string;
    password: string;
    rememberUsername: boolean;
    rememberPassword: boolean;
  };
  save: (
    safeStorage: unknown,
    dir: string,
    payload: { rememberUsername?: boolean; rememberPassword?: boolean },
    username: string,
    password: string,
  ) => { passwordSaved: boolean; warning: string };
  preferencesFile: (dir: string) => string;
};

const encryptedStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`encrypted:${value}`, 'utf8'),
  decryptString: (value: Buffer) => {
    const text = value.toString('utf8');
    if (!text.startsWith('encrypted:')) throw new Error('invalid cipher');
    return text.slice('encrypted:'.length);
  },
};

const dirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctr-login-remember-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('登录账号与密码记忆', () => {
  it('只记住账号时不保存密码', () => {
    const dir = tempDir();
    loginRemember.save(encryptedStorage, dir, { rememberUsername: true }, 'engineer', 'secret123');
    expect(loginRemember.read(encryptedStorage, dir)).toEqual({
      username: 'engineer', password: '', rememberUsername: true, rememberPassword: false,
    });
    const raw = fs.readFileSync(loginRemember.preferencesFile(dir), 'utf8');
    expect(raw).not.toContain('secret123');
    expect(raw).not.toContain('encrypted:');
  });

  it('记住密码时同时记住账号，磁盘仅保存密文且可自动填充', () => {
    const dir = tempDir();
    const result = loginRemember.save(encryptedStorage, dir, { rememberPassword: true }, 'engineer', 'secret123');
    expect(result).toEqual({ passwordSaved: true, warning: '' });
    expect(loginRemember.read(encryptedStorage, dir)).toEqual({
      username: 'engineer', password: 'secret123', rememberUsername: true, rememberPassword: true,
    });
    const raw = fs.readFileSync(loginRemember.preferencesFile(dir), 'utf8');
    expect(raw).not.toContain('secret123');
    expect(raw).toContain('passwordCipher');
  });

  it('取消两个选项后清除账号和密码', () => {
    const dir = tempDir();
    loginRemember.save(encryptedStorage, dir, { rememberPassword: true }, 'engineer', 'secret123');
    loginRemember.save(encryptedStorage, dir, {}, 'engineer', 'secret123');
    expect(loginRemember.read(encryptedStorage, dir)).toEqual({
      username: '', password: '', rememberUsername: false, rememberPassword: false,
    });
    const raw = fs.readFileSync(loginRemember.preferencesFile(dir), 'utf8');
    expect(raw).not.toContain('secret123');
    expect(raw).not.toContain('engineer');
  });

  it('系统无法加密时不保存密码，并明确返回提示', () => {
    const dir = tempDir();
    const unavailable = { ...encryptedStorage, isEncryptionAvailable: () => false };
    const result = loginRemember.save(unavailable, dir, { rememberPassword: true }, 'engineer', 'secret123');
    expect(result.passwordSaved).toBe(false);
    expect(result.warning).toContain('无法加密保存密码');
    expect(loginRemember.read(encryptedStorage, dir)).toEqual({
      username: 'engineer', password: '', rememberUsername: true, rememberPassword: false,
    });
  });

  it('密文损坏时不阻断登录，也不返回错误密码', () => {
    const dir = tempDir();
    loginRemember.save(encryptedStorage, dir, { rememberPassword: true }, 'engineer', 'secret123');
    fs.writeFileSync(loginRemember.preferencesFile(dir), JSON.stringify({
      rememberUsername: true, rememberPassword: true, username: 'engineer', passwordCipher: 'broken',
    }));
    expect(loginRemember.read(encryptedStorage, dir)).toEqual({
      username: 'engineer', password: '', rememberUsername: true, rememberPassword: false,
    });
  });
});
