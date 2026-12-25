import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { read, write, prefsFile } = require('../electron/caeAiPrefs.cjs');

let dir = '';

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caeai-prefs-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('CAE_AI 上次输入偏好', () => {
  it('写入后可原样读回', () => {
    const payload = {
      inp: 'D:/work/model.inp',
      workDir: 'D:/work',
      abaqusVersion: '2026',
      panel: { customer: '长安', project: 'A01', analysis: 'constrained' },
      queue: [{ path: 'D:/work/model.inp', settings: { cpus: '64' } }],
      currentQueue: 'D:/work/model.inp',
    };
    expect(write(dir, payload)).toEqual({ ok: true });
    expect(read(dir)).toEqual(payload);
  });

  it('文件不存在时返回空对象', () => {
    expect(read(dir)).toEqual({});
  });

  it('文件损坏时返回空对象，不影响启动', () => {
    fs.writeFileSync(prefsFile(dir), '{ not json', 'utf8');
    expect(read(dir)).toEqual({});
  });

  it('写入非对象值时不生成非法结构', () => {
    write(dir, null);
    expect(read(dir)).toEqual({});
  });
});
