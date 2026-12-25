/**
 * 证据附件回归测试（《FMEA 库建立策略》4.4「证据留存」）
 *
 * 验证：附件索引解析容错、随记录写入 Parquet 后完整回读、单卡 CSV 末尾输出附件清单。
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import {
  buildFmeaRecord,
  emptyFmeaDraft,
  fmeaRecordToCsv,
  parseFmeaAttachments,
  type FmeaAttachment,
  type FmeaRecord,
} from '../src/report/fmea';

const require = createRequire(import.meta.url);
const { writeFmeaParquet, readFmeaParquet } = require('../electron/fmeaParquet.cjs');

const att = (name: string): FmeaAttachment => ({
  name,
  path: `//server/FMEA/_attachments/FM-CAS-CASE-A-0001/20261225093000-${name}`,
  size: 2048,
  addedAt: '2026-12-25T09:30:00.000Z',
  addedBy: 'u1',
});

function makeRecord(attachments: FmeaAttachment[]): FmeaRecord {
  return {
    ...buildFmeaRecord(
      { ...emptyFmeaDraft(), failureMode: '卡扣根部断裂', action: '根部加厚' },
      { id: 'FM-CAS-CASE-A-0001', username: 'u1' },
    ),
    attachments,
  };
}

describe('附件索引解析 parseFmeaAttachments', () => {
  it('兼容 JSON 字符串 / 数组，缺名称或路径的项丢弃', () => {
    expect(parseFmeaAttachments('')).toEqual([]);
    expect(parseFmeaAttachments('不是 JSON')).toEqual([]);
    expect(parseFmeaAttachments([{ name: '', path: 'x' }, { name: 'a.pdf', path: '' }])).toEqual([]);
    const parsed = parseFmeaAttachments(JSON.stringify([att('路试报告.pdf')]));
    expect(parsed).toHaveLength(1);
    expect(parsed[0].name).toBe('路试报告.pdf');
    expect(parsed[0].size).toBe(2048);
  });

  it('大小为空 / 非法时归零，不抛错', () => {
    const parsed = parseFmeaAttachments([{ name: 'a.pdf', path: 'p', size: 'abc' }]);
    expect(parsed[0].size).toBe(0);
  });
});

describe('附件随记录落盘与导出', () => {
  it('Parquet 写入回读后附件索引完整保留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmea-attach-'));
    try {
      const filePath = path.join(dir, 'FM-CAS-CASE-A-0001.parquet');
      const rec = makeRecord([att('路试报告.pdf'), att('拆解照片.jpg')]);
      await writeFmeaParquet(filePath, rec, false);
      const back = await readFmeaParquet(filePath);
      expect(back.attachments).toHaveLength(2);
      expect(back.attachments[1].name).toBe('拆解照片.jpg');
      expect(back.attachments[0].addedBy).toBe('u1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('单卡 CSV 末尾输出「附件清单」（分号分隔文件名）', () => {
    const csv = fmeaRecordToCsv(makeRecord([att('路试报告.pdf'), att('拆解照片.jpg')])).replace(/^\uFEFF/, '');
    const lines = csv.split('\r\n');
    const header = lines[0].split(',');
    expect(header[header.length - 1]).toBe('附件清单');
    expect(lines[1]).toContain('路试报告.pdf；拆解照片.jpg');
  });

  it('无附件时导出为空列', () => {
    const cells = fmeaRecordToCsv(makeRecord([])).replace(/^\uFEFF/, '').split('\r\n')[1].split(',');
    expect(cells[cells.length - 1]).toBe('""');
  });
});
