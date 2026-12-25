import { describe, expect, it } from 'vitest';
import {
  canChangeStatus,
  canCreate,
  canEdit,
  canExport,
  canSetConfidentiality,
  canView,
  CLEARANCE_RANK,
  FMEA_CLEARANCES,
  FMEA_ROLE_META,
  FMEA_ROLES,
  resolveClearance,
  resolveFmeaRole,
  type FmeaActor,
  type FmeaClearance,
  type FmeaRole,
} from '../src/report/fmeaPermissions';

/** 构造操作者：默认工程师账号 */
function actor(fmeaRole: FmeaRole, clearance: FmeaClearance, username = 'alice'): FmeaActor {
  return { username, role: fmeaRole === '库管理员' ? 'admin' : 'engineer', fmeaRole, clearance };
}

/** 构造记录最小结构 */
function rec(p: Partial<{ confidentiality: string; layer: string; status: string; createdBy: string }> = {}) {
  return {
    confidentiality: '内部',
    layer: '案例层',
    status: 'draft',
    createdBy: 'alice',
    ...p,
  };
}

describe('FMEA 权限 · 常量与默认推导', () => {
  it('角色 / 密级枚举齐全，密级等级递增', () => {
    expect(FMEA_ROLES).toEqual(['库管理员', '家族负责人', '分析师', '评审人', '批准人']);
    expect(FMEA_CLEARANCES).toEqual(['公开', '内部', '秘密', '机密']);
    expect(CLEARANCE_RANK.公开).toBeLessThan(CLEARANCE_RANK.内部);
    expect(CLEARANCE_RANK.内部).toBeLessThan(CLEARANCE_RANK.秘密);
    expect(CLEARANCE_RANK.秘密).toBeLessThan(CLEARANCE_RANK.机密);
    for (const r of FMEA_ROLES) expect(FMEA_ROLE_META[r].duty.length).toBeGreaterThan(0);
  });

  it('缺字段时管理员推导为库管理员 / 机密，工程师推导为分析师 / 内部', () => {
    expect(resolveFmeaRole({ role: 'admin' })).toBe('库管理员');
    expect(resolveClearance({ role: 'admin' })).toBe('机密');
    expect(resolveFmeaRole({ role: 'engineer' })).toBe('分析师');
    expect(resolveClearance({ role: 'engineer' })).toBe('内部');
    // 显式值优先
    expect(resolveFmeaRole({ role: 'admin', fmeaRole: '评审人' })).toBe('评审人');
    expect(resolveClearance({ role: 'engineer', clearance: '秘密' })).toBe('秘密');
  });
});

describe('canView：密级可见性', () => {
  const levels: FmeaClearance[] = ['公开', '内部', '秘密', '机密'];

  it('管理员与库管理员恒可查看任意密级', () => {
    const admin: FmeaActor = { username: 'root', role: 'admin' };
    const keeper = actor('库管理员', '公开', 'k');
    for (const l of levels) {
      expect(canView(rec({ confidentiality: l }), admin)).toBe(true);
      expect(canView(rec({ confidentiality: l }), keeper)).toBe(true);
    }
  });

  it('其他角色按密级等级比较：自身等级 ≥ 记录等级才可见', () => {
    const roles: FmeaRole[] = ['家族负责人', '分析师', '评审人', '批准人'];
    for (const r of roles) {
      for (const self of levels) {
        for (const target of levels) {
          const expected = CLEARANCE_RANK[self] >= CLEARANCE_RANK[target];
          expect(canView(rec({ confidentiality: target }), actor(r, self))).toBe(expected);
        }
      }
    }
  });

  it('记录缺密级时按「内部」处理', () => {
    expect(canView(rec({ confidentiality: '' }), actor('分析师', '公开'))).toBe(false);
    expect(canView(rec({ confidentiality: undefined }), actor('分析师', '内部'))).toBe(true);
  });
});

describe('canCreate：新增记录', () => {
  it('库管理员 / 家族负责人 / 分析师可新增', () => {
    expect(canCreate(actor('库管理员', '内部'))).toBe(true);
    expect(canCreate(actor('家族负责人', '内部'))).toBe(true);
    expect(canCreate(actor('分析师', '内部'))).toBe(true);
  });

  it('评审人 / 批准人不可新增', () => {
    expect(canCreate(actor('评审人', '机密'))).toBe(false);
    expect(canCreate(actor('批准人', '机密'))).toBe(false);
  });
});

describe('canEdit：编辑内容', () => {
  it('库管理员恒可编辑', () => {
    expect(canEdit(rec({ status: 'published', createdBy: 'bob' }), actor('库管理员', '内部'))).toBe(true);
  });

  it('家族负责人可编辑基础层 / 家族层，或本人创建的条目', () => {
    const chief = actor('家族负责人', '内部', 'alice');
    expect(canEdit(rec({ layer: '基础层', createdBy: 'bob' }), chief)).toBe(true);
    expect(canEdit(rec({ layer: '家族层', createdBy: 'bob' }), chief)).toBe(true);
    expect(canEdit(rec({ layer: '项目层', createdBy: 'alice', status: 'published' }), chief)).toBe(true);
    expect(canEdit(rec({ layer: '案例层', createdBy: 'bob' }), chief)).toBe(false);
  });

  it('分析师仅可编辑本人创建且为草稿 / 已修订的记录', () => {
    const analyst = actor('分析师', '内部', 'alice');
    expect(canEdit(rec({ status: 'draft', createdBy: 'alice' }), analyst)).toBe(true);
    expect(canEdit(rec({ status: 'revised', createdBy: 'alice' }), analyst)).toBe(true);
    expect(canEdit(rec({ status: 'published', createdBy: 'alice' }), analyst)).toBe(false);
    expect(canEdit(rec({ status: 'draft', createdBy: 'bob' }), analyst)).toBe(false);
  });

  it('评审人 / 批准人不可编辑内容', () => {
    expect(canEdit(rec({ createdBy: 'alice', status: 'draft', layer: '基础层' }), actor('评审人', '内部'))).toBe(false);
    expect(canEdit(rec({ createdBy: 'alice', status: 'draft', layer: '基础层' }), actor('批准人', '内部'))).toBe(false);
  });
});

describe('canChangeStatus：状态流转', () => {
  it('提交评审：本人 / 家族负责人 / 库管理员', () => {
    expect(canChangeStatus(rec({ createdBy: 'alice' }), actor('分析师', '内部', 'alice'), 'review')).toBe(true);
    expect(canChangeStatus(rec({ createdBy: 'bob' }), actor('分析师', '内部', 'alice'), 'review')).toBe(false);
    expect(canChangeStatus(rec({ createdBy: 'bob' }), actor('家族负责人', '内部', 'alice'), 'review')).toBe(true);
    expect(canChangeStatus(rec({ createdBy: 'bob' }), actor('库管理员', '内部', 'alice'), 'review')).toBe(true);
  });

  it('发布 / 打回草稿：评审人 / 批准人 / 库管理员', () => {
    for (const target of ['published', 'draft'] as const) {
      expect(canChangeStatus(rec(), actor('评审人', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('批准人', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('库管理员', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('分析师', '内部'), target)).toBe(false);
      expect(canChangeStatus(rec(), actor('家族负责人', '内部'), target)).toBe(false);
    }
  });

  it('作废：仅批准人与库管理员', () => {
    expect(canChangeStatus(rec(), actor('批准人', '内部'), 'voided')).toBe(true);
    expect(canChangeStatus(rec(), actor('库管理员', '内部'), 'voided')).toBe(true);
    expect(canChangeStatus(rec(), actor('评审人', '内部'), 'voided')).toBe(false);
    expect(canChangeStatus(rec(), actor('家族负责人', '内部'), 'voided')).toBe(false);
    expect(canChangeStatus(rec(), actor('分析师', '内部'), 'voided')).toBe(false);
  });

  it('应用 / 待复审 / 修订 / 归档：家族负责人 / 批准人 / 库管理员', () => {
    for (const target of ['applied', 'reviewDue', 'revised', 'archived'] as const) {
      expect(canChangeStatus(rec(), actor('家族负责人', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('批准人', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('库管理员', '内部'), target)).toBe(true);
      expect(canChangeStatus(rec(), actor('分析师', '内部'), target)).toBe(false);
      expect(canChangeStatus(rec(), actor('评审人', '内部'), target)).toBe(false);
    }
  });
});

describe('canExport：导出', () => {
  it('库管理员恒可导出', () => {
    expect(canExport(rec({ confidentiality: '机密' }), actor('库管理员', '公开'))).toBe(true);
  });

  it('秘密 / 机密记录仅批准人与库管理员可导出', () => {
    for (const level of ['秘密', '机密'] as const) {
      expect(canExport(rec({ confidentiality: level }), actor('批准人', '机密'))).toBe(true);
      expect(canExport(rec({ confidentiality: level }), actor('家族负责人', '机密'))).toBe(false);
      expect(canExport(rec({ confidentiality: level }), actor('分析师', '机密'))).toBe(false);
      expect(canExport(rec({ confidentiality: level }), actor('评审人', '机密'))).toBe(false);
    }
  });

  it('其余密级按可查看判定', () => {
    for (const level of ['公开', '内部'] as const) {
      expect(canExport(rec({ confidentiality: level }), actor('分析师', '内部'))).toBe(true);
      expect(canExport(rec({ confidentiality: level }), actor('分析师', '公开'))).toBe(
        canView(rec({ confidentiality: level }), actor('分析师', '公开')),
      );
    }
  });
});

describe('canSetConfidentiality：密级设置', () => {
  it('管理员与库管理员可设任意等级', () => {
    const admin: FmeaActor = { username: 'root', role: 'admin' };
    for (const l of FMEA_CLEARANCES) {
      expect(canSetConfidentiality(l, admin)).toBe(true);
      expect(canSetConfidentiality(l, actor('库管理员', '公开'))).toBe(true);
    }
  });

  it('其他角色只能设置不高于自身 clearance 的等级', () => {
    for (const role of ['家族负责人', '分析师', '评审人', '批准人'] as FmeaRole[]) {
      for (const self of FMEA_CLEARANCES) {
        for (const target of FMEA_CLEARANCES) {
          expect(canSetConfidentiality(target, actor(role, self))).toBe(
            CLEARANCE_RANK[target] <= CLEARANCE_RANK[self],
          );
        }
      }
    }
  });
});
