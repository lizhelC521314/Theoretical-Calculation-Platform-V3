import { afterEach, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AuthResult } from '../src/api';

const require = createRequire(import.meta.url);
const bcrypt = require('bcryptjs') as { hashSync: (password: string, rounds: number) => string };
const authStore = require('../electron/material/authStore.cjs') as {
  init(dir: string): void;
  register(p: { username: string; password: string; displayName?: string }): AuthResult;
  login(p: { username: string; password: string }): AuthResult;
};

const dirs: string[] = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctr-material-auth-'));
  dirs.push(dir);
  return dir;
}

function dataFile(dir: string) {
  return path.join(dir, 'ctr-data.json');
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('材料版账号存储兼容', () => {
  it('已有账号可登录，登录写回保留其他本地数据', () => {
    const dir = tempDir();
    const original = {
      schemaVersion: 1,
      users: [{
        id: 'existing-id',
        username: 'engineer',
        displayName: '既有用户',
        passwordHash: bcrypt.hashSync('secret123', 4),
        role: 'engineer',
        createdAt: '2026-01-01T00:00:00.000Z',
        lastLoginAt: null,
      }],
      history: [{ id: 'history-to-preserve' }],
      projects: [{ id: 'project-to-preserve' }],
      settings: { license: 'preserve-me' },
      unknownFutureField: { value: 42 },
    };
    fs.writeFileSync(dataFile(dir), JSON.stringify(original), 'utf8');
    authStore.init(dir);

    const result = authStore.login({ username: 'ENGINEER', password: 'secret123' });
    expect(result.ok).toBe(true);
    expect(result.user?.displayName).toBe('既有用户');
    expect(result.user?.lastLoginAt).not.toBeNull();

    const saved = JSON.parse(fs.readFileSync(dataFile(dir), 'utf8'));
    expect(saved.history).toEqual(original.history);
    expect(saved.projects).toEqual(original.projects);
    expect(saved.settings).toEqual(original.settings);
    expect(saved.unknownFutureField).toEqual({ value: 42 });
    expect(saved.users).toHaveLength(1);
  });

  it('注册保持角色、唯一性和密码哈希规则', () => {
    const dir = tempDir();
    authStore.init(dir);
    expect(authStore.register({ username: 'ab', password: 'secret123' }).ok).toBe(false);
    expect(authStore.register({ username: 'admin', password: '123' }).ok).toBe(false);

    const admin = authStore.register({ username: 'admin', password: 'secret123', displayName: '管理员' });
    const engineer = authStore.register({ username: 'worker', password: 'worker-secret' });
    expect(admin.user?.role).toBe('admin');
    expect(engineer.user?.role).toBe('engineer');
    expect(authStore.register({ username: 'ADMIN', password: 'another-secret' }).ok).toBe(false);
    expect(authStore.login({ username: 'admin', password: 'wrong-password' }).ok).toBe(false);
    expect(authStore.login({ username: 'worker', password: 'worker-secret' }).ok).toBe(true);

    const raw = fs.readFileSync(dataFile(dir), 'utf8');
    expect(raw).not.toContain('secret123');
    expect(raw).not.toContain('worker-secret');
    expect(raw).toContain('passwordHash');
  });

  it('向没有 users 字段的旧数据注册时仍保留未知字段', () => {
    const dir = tempDir();
    fs.writeFileSync(dataFile(dir), JSON.stringify({ settings: { keep: true }, custom: ['kept'] }), 'utf8');
    authStore.init(dir);
    expect(authStore.register({ username: 'first-admin', password: 'secret123' }).ok).toBe(true);
    const saved = JSON.parse(fs.readFileSync(dataFile(dir), 'utf8'));
    expect(saved.settings).toEqual({ keep: true });
    expect(saved.custom).toEqual(['kept']);
    expect(saved.users[0].role).toBe('admin');
  });
});
