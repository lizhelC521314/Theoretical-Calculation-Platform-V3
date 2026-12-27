import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_COEF,
  conditionWeight,
  defaultPosition,
  monthOf,
  reviewWeightOf,
  reviewWorkloadOf,
  supportCap,
  supportIncluded,
  summarizeMonth,
  taskWorkload,
} from '../src/caeWork/workload';
import { ANALYSIS_TYPES } from '../src/caeWork/workflow';
import type { CaeCondition, CaeReview, CaeTask } from '../src/caeWork/types';

const T0 = '2026-01-05T09:00:00.000Z';

function cond(p: Partial<CaeCondition> = {}): CaeCondition {
  return {
    id: `c-${Math.random().toString(36).slice(2, 8)}`,
    name: '额定工况',
    type: '强度/刚度',
    boundary: '',
    target: '',
    novelty: 'variant',
    share: 100,
    ...p,
  };
}

function review(node: CaeReview['node'], reviewerId: string): CaeReview {
  return {
    node,
    decision: 'pass',
    opinion: '',
    reviewerId,
    reviewerName: reviewerId,
    at: T0,
  };
}

function task(p: Partial<CaeTask> & { id: string }): CaeTask {
  const base = {
    code: `CAE-2026-${p.id}`,
    projectId: null,
    projectName: '',
    title: '测试任务',
    analysisType: '强度/刚度',
    priority: 'P2' as const,
    nature: 'production' as const,
    grade: 'B' as const,
    assigneeId: 'u-eng',
    assigneeName: '工程师甲',
    createdById: 'u-req',
    createdByName: '需求方',
    dueDate: '',
    conditions: [cond()],
    inputConfirmed: true,
    acceptanceCriteria: '',
    report: null,
    reviews: [],
    acceptance: null,
    status: 'archived' as const,
    auditLog: [],
    createdAt: T0,
    updatedAt: T0,
  };
  return { ...base, ...p } as CaeTask;
}

describe('CAE 工作量折算（附表 4）', () => {
  it('强度/刚度 × B × 变型 = 1.10', () => {
    expect(conditionWeight(cond(), 'B')).toBe(1.1);
  });

  it('碰撞/安全 × A × 全新 = 1.5 × 1.3 × 1.2 = 2.34', () => {
    expect(conditionWeight(cond({ type: '碰撞/安全', novelty: 'new' }), 'A')).toBe(2.34);
  });

  it('贡献比例 50% 折半', () => {
    expect(conditionWeight(cond({ share: 50 }), 'B')).toBe(0.55);
  });

  it('兼容早期分析类型写法（模态/NVH = 1.3）', () => {
    expect(conditionWeight(cond({ type: '模态/NVH' }), 'C')).toBe(1.17);
  });

  it('现行分析类型系数（按附表 4 邻近类归并）', () => {
    expect(conditionWeight(cond({ type: '强度' }), 'B')).toBe(1.1);
    // 1.3 × 1.1 × 1.0
    expect(conditionWeight(cond({ type: '自由模态' }), 'B')).toBe(1.43);
    expect(conditionWeight(cond({ type: '频响分析' }), 'B')).toBe(1.43);
    expect(conditionWeight(cond({ type: '随机振动' }), 'B')).toBe(1.43);
    expect(conditionWeight(cond({ type: '疲劳寿命' }), 'B')).toBe(1.32);
    expect(conditionWeight(cond({ type: '蠕变' }), 'B')).toBe(1.32);
    // 1.5 × 1.3 × 1.0
    expect(conditionWeight(cond({ type: '爆破' }), 'A')).toBe(1.95);
  });

  it('三个子模块共用的分析类型字典完整且均有折算系数', () => {
    expect(ANALYSIS_TYPES).toEqual([
      'CFD',
      'TL',
      '强度',
      '自由模态',
      '约束模态',
      '动刚度',
      '进气口噪声',
      '塌陷',
      '爆破',
      '频响分析',
      '随机振动',
      '疲劳寿命',
      '蠕变',
      '其他',
    ]);
    for (const type of ANALYSIS_TYPES) expect(ANALYSIS_COEF[type]).toBeDefined();
  });

  it('任务合计为逐工况之和', () => {
    const t = task({
      id: 't1',
      conditions: [cond(), cond({ type: 'NVH', novelty: 'new' })],
    });
    // 1.1 + 1.3×1.1×1.2 = 1.1 + 1.716
    expect(taskWorkload(t).total).toBe(2.82);
    expect(taskWorkload(t).rows).toHaveLength(2);
  });
});

describe('评审类工作量（第四十二条）', () => {
  it('技术审核 = 0.1 + 0.02 × 工况数', () => {
    expect(reviewWeightOf('technical', 3)).toBe(0.16);
    expect(reviewWeightOf('standard', 3)).toBe(0.08);
    expect(reviewWeightOf('approval', 3)).toBe(0.08);
  });

  it('只累计本人签署的节点', () => {
    const tasks = [
      task({ id: 't1', conditions: [cond(), cond()], reviews: [review('technical', 'u-leader')] }),
      task({ id: 't2', conditions: [cond()], reviews: [review('approval', 'u-other')] }),
    ];
    expect(reviewWorkloadOf(tasks, 'u-leader')).toBe(0.14);
    expect(reviewWorkloadOf(tasks, 'u-other')).toBe(0.06);
  });
});

describe('岗位定额与支持类上限（附表 12、第四十三条）', () => {
  it('核心工作量高时取 25% 核心', () => {
    expect(supportCap(20, '仿真工程师')).toBe(5);
  });

  it('核心工作量低时取岗位定额', () => {
    expect(supportCap(4, '仿真工程师')).toBe(2);
    expect(supportCap(0, '室主任/管理岗')).toBe(4);
  });

  it('行政/支持岗不适用 25% 上限，直接取定额 6.0', () => {
    expect(supportCap(100, '行政/支持岗')).toBe(6);
  });

  it('计入量取小值，超出部分单独记录', () => {
    expect(supportIncluded(8, 5)).toBe(5);
    expect(supportIncluded(3, 5)).toBe(3);
  });

  it('缺省岗位按角色推导', () => {
    expect(defaultPosition('admin')).toBe('室主任/管理岗');
    expect(defaultPosition('engineer')).toBe('仿真工程师');
  });
});

describe('月度汇总', () => {
  const tasks: CaeTask[] = [
    // 生产 1.10
    task({ id: 't1', nature: 'production', conditions: [cond()], reviews: [review('technical', 'u-leader')] }),
    // 科研 1.0 × 1.1 × 1.2 = 1.32
    task({ id: 't2', nature: 'research', conditions: [cond({ novelty: 'new' })], reviews: [review('approval', 'u-leader')] }),
    // 支持类 3 × 1.1 = 3.30
    task({
      id: 't3',
      nature: 'support',
      conditions: [cond(), cond(), cond()],
      reviews: [review('standard', 'u-leader')],
    }),
    // 其他月份，应排除
    task({
      id: 't4',
      conditions: [cond()],
      acceptance: { decision: 'pass', score: 5, opinion: '', byId: 'u-req', byName: '需求方', at: '2026-02-03T00:00:00.000Z' },
    }),
    // 已取消，应排除
    task({ id: 't5', status: 'cancelled', conditions: [cond()] }),
  ];

  const positions = { 'u-eng': '仿真工程师', 'u-leader': '室主任/管理岗' };

  it('按人汇总生产/科研/支持类/评审类', () => {
    const rows = summarizeMonth(tasks, '2026-01', positions);
    expect(rows).toHaveLength(2);
    const eng = rows.find((r) => r.personId === 'u-eng')!;
    expect(eng.production).toBe(1.1);
    expect(eng.research).toBe(1.32);
    expect(eng.supportRaw).toBe(3.3);
    expect(eng.core).toBe(2.42);
    expect(eng.supportCap).toBe(2);
    expect(eng.supportIncluded).toBe(2);
    expect(eng.supportOverflow).toBe(1.3);
    expect(eng.taskCount).toBe(3);
    // 2.42 + 2.00 + 0
    expect(eng.total).toBe(4.42);
  });

  it('评审类计入审核人', () => {
    const rows = summarizeMonth(tasks, '2026-01', positions);
    const leader = rows.find((r) => r.personId === 'u-leader')!;
    // 0.12 + 0.06 + 0.08
    expect(leader.review).toBe(0.26);
    expect(leader.core).toBe(0);
    expect(leader.total).toBe(0.26);
    expect(leader.position).toBe('室主任/管理岗');
  });

  it('已取消与其他月份的的任务不计入', () => {
    const rows = summarizeMonth(tasks, '2026-02', positions);
    expect(rows.map((r) => r.personId)).toEqual(['u-eng']);
    expect(rows[0].production).toBe(1.1);
  });

  it('统计月份优先取验收时间', () => {
    expect(monthOf(task({ id: 'x', updatedAt: '2026-03-01T00:00:00.000Z' }))).toBe('2026-03');
    expect(
      monthOf(
        task({
          id: 'y',
          updatedAt: '2026-03-01T00:00:00.000Z',
          acceptance: { decision: 'pass', score: 5, opinion: '', byId: '', byName: '', at: '2026-01-20T00:00:00.000Z' },
        }),
      ),
    ).toBe('2026-01');
  });
});
