/**
 * 审核 / 批准两级签核回归测试（《FMEA 库建立策略》9.4）
 *
 * 覆盖：签核状态推进（审核 → 批准）、打回重提后重新签核、
 * 职责分离（编制人不审自己、审核人不自审自批、管理员可代签）与 Parquet 落盘回读。
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { buildFmeaRecord, emptyFmeaDraft, type FmeaRecord, type FmeaStatusChange } from '../src/report/fmea';
import {
  isSignoffComplete,
  newFmeaSignoff,
  parseFmeaSignoffs,
  signoffSignature,
  signoffState,
} from '../src/report/fmeaSignoff';
import { canSignoff, type FmeaActor } from '../src/report/fmeaPermissions';

const require = createRequire(import.meta.url);
const { writeFmeaParquet, readFmeaParquet } = require('../electron/fmeaParquet.cjs');

const authorActor: FmeaActor = { username: 'u1', role: 'engineer', fmeaRole: '分析师' };
const reviewerActor: FmeaActor = { username: 'u2', role: 'engineer', fmeaRole: '评审人' };
const approverActor: FmeaActor = { username: 'u3', role: 'engineer', fmeaRole: '批准人' };
const adminActor: FmeaActor = { username: 'admin', role: 'admin' };

/** 造一条处于评审中的记录（默认已提交评审） */
function makeInReview(history: FmeaStatusChange[] = []): FmeaRecord {
  const rec = buildFmeaRecord(
    { ...emptyFmeaDraft(), failureMode: '卡扣根部断裂', action: '根部加厚', owner: '张三' },
    { id: 'FM-CAS-CASE-A-0001', username: 'u1', displayName: '张三' },
  );
  return {
    ...rec,
    status: 'review',
    statusHistory:
      history.length > 0
        ? history
        : [{ from: 'draft', to: 'review', at: '2026-12-01T09:00:00.000Z', by: '张三' }],
  };
}

const reviewSignoff = (at = '2026-12-02T09:00:00.000Z') =>
  newFmeaSignoff({
    id: 'FM-CAS-CASE-A-0001',
    version: 'V0.1',
    level: '审核',
    username: 'u2',
    displayName: '李四',
    at,
    opinion: '失效链完整',
  });
const approveSignoff = (at = '2026-12-03T09:00:00.000Z') =>
  newFmeaSignoff({
    id: 'FM-CAS-CASE-A-0001',
    version: 'V1.0',
    level: '批准',
    username: 'u3',
    displayName: '王五',
    at,
    opinion: '同意发布',
  });

describe('签核数据结构', () => {
  it('电子签名串：编号@版本#等级:操作人:时间', () => {
    expect(
      signoffSignature({
        id: 'FM-CAS-CASE-A-0001',
        version: 'V1.0',
        level: '批准',
        by: 'u3',
        at: '2026-12-03T09:00:00.000Z',
      }),
    ).toBe('FM-CAS-CASE-A-0001@V1.0#批准:u3:2026-12-03T09:00:00.000Z');
  });

  it('解析容错：JSON 字符串 / 数组均可，非法项丢弃，缺签名时补算', () => {
    expect(parseFmeaSignoffs('')).toEqual([]);
    expect(parseFmeaSignoffs('不是 JSON')).toEqual([]);
    expect(parseFmeaSignoffs([{ level: '未知', by: 'u1', at: 'x' }])).toEqual([]);
    const parsed = parseFmeaSignoffs(
      JSON.stringify([{ level: '审核', by: 'u2', at: '2026-12-02T09:00:00.000Z', version: 'V0.1' }]),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0].byDisplay).toBe('u2');
    expect(parsed[0].signature).toBe('@V0.1#审核:u2:2026-12-02T09:00:00.000Z');
  });
});

describe('两级签核状态 signoffState', () => {
  it('评审中：先待审核，审核后待批准，批准后完成', () => {
    const base = makeInReview();
    expect(signoffState(base).pending).toBe('审核');
    expect(isSignoffComplete(base)).toBe(false);

    const reviewed: FmeaRecord = { ...base, signoffs: [reviewSignoff()] };
    expect(signoffState(reviewed).pending).toBe('批准');
    expect(signoffState(reviewed).review?.byDisplay).toBe('李四');
    expect(isSignoffComplete(reviewed)).toBe(false);

    const approved: FmeaRecord = { ...reviewed, signoffs: [reviewSignoff(), approveSignoff()] };
    expect(signoffState(approved).pending).toBeNull();
    expect(isSignoffComplete(approved)).toBe(true);
  });

  it('打回草稿后重新提交评审：上一轮签核不计，需重新审核', () => {
    const history: FmeaStatusChange[] = [
      { from: 'draft', to: 'review', at: '2026-12-01T09:00:00.000Z', by: '张三' },
      { from: 'review', to: 'draft', at: '2026-12-04T09:00:00.000Z', by: '评审组', note: '补材料' },
      { from: 'draft', to: 'review', at: '2026-12-10T09:00:00.000Z', by: '张三' },
    ];
    const rec: FmeaRecord = { ...makeInReview(history), signoffs: [reviewSignoff(), approveSignoff()] };
    const st = signoffState(rec);
    expect(st.submittedAt).toBe('2026-12-10T09:00:00.000Z');
    expect(st.review).toBeNull();
    expect(st.pending).toBe('审核');
    expect(isSignoffComplete(rec)).toBe(false);
  });

  it('非评审状态不产生签核待办', () => {
    const draft: FmeaRecord = { ...makeInReview(), status: 'draft' };
    expect(signoffState(draft).pending).toBeNull();
  });
});

describe('签核权限与职责分离 canSignoff', () => {
  const record = { createdBy: 'u1' };

  it('角色限制：审核要评审人、批准要批准人', () => {
    expect(canSignoff(record, reviewerActor, '审核').ok).toBe(true);
    expect(canSignoff(record, approverActor, '批准').ok).toBe(true);
    expect(canSignoff(record, authorActor, '审核').ok).toBe(false);
    expect(canSignoff(record, authorActor, '审核').reason).toContain('评审人');
    expect(canSignoff(record, reviewerActor, '批准').ok).toBe(false);
  });

  it('编制人不能审核 / 批准自己的条目（非管理员）', () => {
    const authorReviewer: FmeaActor = { username: 'u1', role: 'engineer', fmeaRole: '评审人' };
    const authorApprover: FmeaActor = { username: 'u1', role: 'engineer', fmeaRole: '批准人' };
    expect(canSignoff(record, authorReviewer, '审核').ok).toBe(false);
    expect(canSignoff(record, authorReviewer, '审核').reason).toContain('编制人');
    expect(canSignoff(record, authorApprover, '批准').ok).toBe(false);
  });

  it('审核人不能同时批准（自审自批），管理员可代签', () => {
    // 同一人（库管理员）先审核再批准 → 拒绝，防止自审自批
    const librarian: FmeaActor = { username: 'u2', role: 'engineer', fmeaRole: '库管理员' };
    expect(canSignoff(record, librarian, '批准', 'u2').ok).toBe(false);
    expect(canSignoff(record, librarian, '批准', 'u2').reason).toContain('自审自批');
    expect(canSignoff(record, approverActor, '批准', 'u2').ok).toBe(true);
    // 管理员代签：跳过职责分离，签名仍留痕
    expect(canSignoff(record, adminActor, '审核').ok).toBe(true);
    expect(canSignoff(record, adminActor, '批准', 'admin').ok).toBe(true);
  });
});

describe('签核随记录落盘', () => {
  it('Parquet 写入回读后签核字段完整保留', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmea-signoff-'));
    try {
      const filePath = path.join(dir, 'FM-CAS-CASE-A-0001.parquet');
      const rec: FmeaRecord = { ...makeInReview(), signoffs: [reviewSignoff(), approveSignoff()] };
      await writeFmeaParquet(filePath, rec, false);
      const back = await readFmeaParquet(filePath);
      expect(back.signoffs).toHaveLength(2);
      expect(back.signoffs[0].level).toBe('审核');
      expect(back.signoffs[1].signature).toBe(approveSignoff().signature);
      expect(signoffState(back).approve?.by).toBe('u3');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
