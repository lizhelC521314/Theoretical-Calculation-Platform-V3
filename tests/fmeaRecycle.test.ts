/**
 * 删除审批与回收站权限回归测试（9.x 删除管控）
 *
 * 规则：库管理员 / 系统管理员可删；家族负责人仅限基础层与家族层；
 * 分析师不可删；范围外记录任何人（除库管理员）都不可删；彻底销毁仅库管理员。
 */
import { describe, expect, it } from 'vitest';
import { canDelete, canPurge, type FmeaActor } from '../src/report/fmeaPermissions';

const actor = (patch: Partial<FmeaActor>): FmeaActor => ({
  username: 'u1',
  role: 'engineer',
  fmeaRole: '分析师',
  clearance: '内部',
  ...patch,
});

const rec = (layer: string, project = '') => ({ layer, linkedProject: project, confidentiality: '内部' });

describe('canDelete：删除进回收站的准入', () => {
  it('库管理员 / 系统管理员不受层级与范围限制', () => {
    expect(canDelete(rec('项目层', 'C项目'), actor({ fmeaRole: '库管理员' }))).toBe(true);
    expect(canDelete(rec('项目层', 'C项目'), actor({ role: 'admin' }))).toBe(true);
  });

  it('家族负责人只能删基础层 / 家族层，且需在范围内', () => {
    const lead = actor({ fmeaRole: '家族负责人', fmeaScopes: ['A项目'] });
    expect(canDelete(rec('基础层'), lead)).toBe(true);
    expect(canDelete(rec('家族层'), lead)).toBe(true);
    expect(canDelete(rec('项目层'), lead)).toBe(false);
    expect(canDelete(rec('基础层', 'C项目'), lead)).toBe(false);
  });

  it('分析师与评审人 / 批准人不可删除', () => {
    expect(canDelete(rec('基础层'), actor({}))).toBe(false);
    expect(canDelete(rec('基础层'), actor({ fmeaRole: '评审人' }))).toBe(false);
    expect(canDelete(rec('基础层'), actor({ fmeaRole: '批准人' }))).toBe(false);
  });
});

describe('canPurge：彻底销毁的准入', () => {
  it('仅库管理员与系统管理员', () => {
    expect(canPurge(actor({ fmeaRole: '库管理员' }))).toBe(true);
    expect(canPurge(actor({ role: 'admin' }))).toBe(true);
    expect(canPurge(actor({ fmeaRole: '家族负责人' }))).toBe(false);
    expect(canPurge(actor({}))).toBe(false);
  });
});
