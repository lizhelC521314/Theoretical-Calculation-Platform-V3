/**
 * 导出审批 / 水印 / 导出登记回归测试（9.x 外发控制）
 *
 * 覆盖：最高密级判定、复核阈值（秘密·机密、批量 ≥ 20）、水印块生成与幂等、
 * 水印行不干扰 CSV 回导、导出登记状态、待复核计数。
 */
import { describe, expect, it } from 'vitest';
import {
  EXPORT_APPROVAL_BATCH,
  buildExportLog,
  countPendingExportLogs,
  exportNeedsApproval,
  maxConfidentialityOf,
  stripExportWatermark,
  watermarkLines,
  withExportWatermark,
  type ExportWatermarkMeta,
} from '../src/report/fmeaExport';
import { buildFmeaRecord, emptyFmeaDraft, fmeaRecordToCsv, parseFmeaCsv } from '../src/report/fmea';

const meta: ExportWatermarkMeta = {
  by: '张三（u1）',
  at: '2026-12-25T10:20:00.000Z',
  confidentiality: '秘密',
  platform: '汽车零部件数字设计平台 v3.0.2',
  kind: '工作表',
  purpose: '项目评审',
  recipient: '质量部',
};

const recOf = (confidentiality: string, id = 'FM-001') => ({ id, confidentiality });

describe('密级与复核判定', () => {
  it('取最高密级，空值按内部', () => {
    expect(maxConfidentialityOf([])).toBe('内部');
    expect(maxConfidentialityOf([{ confidentiality: '公开' }, { confidentiality: '秘密' }])).toBe('秘密');
    expect(maxConfidentialityOf([{ confidentiality: '' }])).toBe('内部');
  });

  it('秘密 / 机密或批量达到阈值才需复核', () => {
    expect(exportNeedsApproval([recOf('内部')])).toEqual({ required: false, reason: '' });
    expect(exportNeedsApproval([recOf('机密')]).required).toBe(true);
    expect(exportNeedsApproval([recOf('秘密')]).reason).toContain('秘密');
    const many = Array.from({ length: EXPORT_APPROVAL_BATCH }, (_, i) => recOf('内部', `FM-${i}`));
    expect(exportNeedsApproval(many).required).toBe(true);
    expect(exportNeedsApproval(many).reason).toContain('批量');
    // 阈值可调
    expect(exportNeedsApproval([recOf('内部'), recOf('内部')], { batchLimit: 2 }).required).toBe(true);
  });
});

describe('水印块', () => {
  it('水印包含导出人、时间、密级、用途、接收方与免责声明', () => {
    const lines = watermarkLines(meta).join('\n');
    expect(lines).toContain('张三（u1）');
    expect(lines).toContain('2026-12-25 10:20');
    expect(lines).toContain('秘密');
    expect(lines).toContain('项目评审');
    expect(lines).toContain('质量部');
    expect(lines).toContain('禁止外传');
    // 全部以 # 开头，便于回导时跳过
    expect(watermarkLines(meta).every((l) => l.startsWith('#'))).toBe(true);
  });

  it('追加水印幂等，strip 后恢复原 CSV', () => {
    const csv = 'A,B\r\n1,2';
    const once = withExportWatermark(csv, meta);
    const twice = withExportWatermark(once, meta);
    expect(twice.split('导出水印').length).toBe(2); // 只出现一次标题
    expect(stripExportWatermark(twice).trim()).toBe('A,B\r\n1,2');
  });

  it('带水印的 CSV 仍可回导（水印行被跳过）', () => {
    const rec = buildFmeaRecord(
      { ...emptyFmeaDraft(), failureMode: '卡扣断裂', action: '根部加厚' },
      { id: 'FM-CAS-CASE-A-0001', username: 'u1' },
    );
    const watermarked = withExportWatermark(fmeaRecordToCsv(rec), meta);
    const parsed = parseFmeaCsv(watermarked);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].draft.failureMode).toBe('卡扣断裂');
  });
});

describe('导出登记', () => {
  it('需要复核记「待复核」，否则「已登记」', () => {
    expect(buildExportLog(meta, [recOf('秘密')]).status).toBe('待复核');
    expect(buildExportLog(meta, [recOf('内部')]).status).toBe('已登记');
    const log = buildExportLog(meta, [recOf('内部'), recOf('秘密', 'FM-002')]);
    expect(log.count).toBe(2);
    expect(log.ids).toEqual(['FM-001', 'FM-002']);
    expect(log.maxConfidentiality).toBe('秘密');
    expect(log.purpose).toBe('项目评审');
    expect(log.recipient).toBe('质量部');
  });

  it('待复核计数只统计待复核', () => {
    const base = buildExportLog(meta, [recOf('内部')]);
    expect(
      countPendingExportLogs([
        { ...base, id: 'E1', status: '待复核' },
        { ...base, id: 'E2', status: '已批准' },
      ]),
    ).toBe(1);
  });
});
