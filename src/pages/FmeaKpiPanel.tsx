/**
 * FMEA 库 KPI 看板（P2，《FMEA 库建立策略》7.5 表 7-4「KPI 口径」）
 *
 * 统计逻辑全部在 report/fmeaKpi.ts（纯函数、可单测），本组件只负责展示：
 * 指标卡片 + 分布条形 + 数据质量问题清单。不引入图表库，条形用 div 宽度百分比。
 * records 由页面传入（已按密级过滤，通常是当前筛选结果），组件内不做权限判断。
 */
import { useMemo, useState } from 'react';
import { computeFmeaKpi, formatRate, kpiToCsv, FMEA_KPI_REQUIRED_FIELDS, type FmeaKpiDistribution } from '../report/fmeaKpi';
import { fmeaReviewAlerts, type FmeaRecord } from '../report/fmea';

interface Props {
  /** 当前可见条目（已按密级过滤，可按筛选收敛） */
  records: FmeaRecord[];
  /** 导出 CSV：沿用页面已有的保存方式（自动加 BOM） */
  onExport: (text: string, fileName: string) => void;
  /** 点击问题清单编号时定位条目（可选） */
  onSelect?: (id: string) => void;
  onClose: () => void;
}

/** 时间窗口选项（只影响案例回流统计） */
const MONTH_OPTIONS = [12, 24, 36];

/** 问题清单最多列出的编号数 */
const PROBLEM_LIST_LIMIT = 20;

/** 复审到期提醒窗口（天）：与检索页「30 天内到期」筛选保持一致 */
const REVIEW_ALERT_DAYS = 30;

/** 问题清单类型 */
type ProblemKey = 'overdueActions' | 'overdueReview' | 'incomplete' | 'missingSource' | 'duplicates';

/** 导出文件名用的日期戳 YYYYMMDD（本地日期） */
function dateStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

/** 一组横向条形：名称 + 数量，宽度按组内最大值归一 */
function DistributionBars({ title, data }: { title: string; data: FmeaKpiDistribution }) {
  const entries = Object.entries(data);
  const max = entries.reduce((m, [, n]) => Math.max(m, n), 0);
  return (
    <div className="fmea-kpi-dist">
      <div className="fmea-kpi-dist-title">{title}</div>
      {entries.length === 0 ? (
        <div className="fmea-kpi-dist-empty">无数据</div>
      ) : (
        entries.map(([label, n]) => (
          <div className="fmea-kpi-bar" key={label} title={`${label}：${n} 条`}>
            <span className="fmea-kpi-bar-label">{label}</span>
            <span className="fmea-kpi-bar-track">
              <span className="fmea-kpi-bar-fill" style={{ width: `${max > 0 ? (n / max) * 100 : 0}%` }} />
            </span>
            <span className="fmea-kpi-bar-num">{n}</span>
          </div>
        ))
      )}
    </div>
  );
}

export function FmeaKpiPanel({ records, onExport, onSelect, onClose }: Props) {
  /** 案例回流窗口（月），只影响「近 N 个月新增案例」 */
  const [months, setMonths] = useState(12);
  /** 当前展开的问题清单（null = 全部收起） */
  const [openProblem, setOpenProblem] = useState<ProblemKey | null>(null);
  const kpi = useMemo(() => computeFmeaKpi(records, { months }), [records, months]);
  /** 复审到期提醒（30 天窗口）：与检索页提醒条口径一致 */
  const alerts = useMemo(() => fmeaReviewAlerts(records, undefined, REVIEW_ALERT_DAYS), [records]);

  const requiredLabels = FMEA_KPI_REQUIRED_FIELDS.map((f) => f.label).join(' / ');

  const cards: Array<{ key: string; label: string; value: string; sub: string; hint: string }> = [
    {
      key: 'total',
      label: '条目总数',
      value: String(kpi.total),
      sub: `草稿 ${kpi.draftCount} 条`,
      hint: '当前口径下的可见条目总数（已按密级过滤，按当前筛选统计）',
    },
    {
      key: 'published',
      label: '已发布',
      value: String(kpi.published),
      sub: `占比 ${formatRate(kpi.published / kpi.total)}`,
      hint: '已发布 / 应用中 / 待复审 / 已修订（评审通过、可被设计人员引用的条目）',
    },
    {
      key: 'field',
      label: '字段完整率',
      value: formatRate(kpi.fieldCompleteRate),
      sub: `${kpi.fieldCompleteCount}/${kpi.total}，缺项 ${kpi.incompleteCount} 条`,
      hint: `必填字段全非空：${requiredLabels}`,
    },
    {
      key: 'chain',
      label: '失效链完整率',
      value: formatRate(kpi.chainCompleteRate),
      sub: `${kpi.chainCompleteCount}/${kpi.total}`,
      hint: '失效后果 + 失效模式 + 失效起因均非空，且已算出 AP（S/O/D 齐全）',
    },
    {
      key: 'firstPass',
      label: '评审一次通过率',
      value: formatRate(kpi.firstPassReviewRate),
      sub: `${kpi.firstPassCount}/${kpi.reviewedCount} 条提交过评审`,
      hint: '提交过评审的条目中，首次评审即通过的比例（被打回后再次通过的不计）',
    },
    {
      key: 'reuse',
      label: '复用率',
      value: formatRate(kpi.reuse.reuseRate),
      sub: `被复用 ${kpi.reuse.reusedEntries} 条 · 复用 ${kpi.reuse.reuseTimes} 次 · 引用 ${kpi.reuse.citedCount} 次`,
      hint: '复用率 = 被复用条目数 ÷ 条目总数；复用按 reuseLinks 来源去重，引用按 citations 计数',
    },
    {
      key: 'action',
      label: '措施按期关闭率',
      value: formatRate(kpi.actions.closeRate),
      sub: `按期 ${kpi.actions.closedOnTime}/${kpi.actions.planned} · 逾期 ${kpi.actions.overdue} 条`,
      hint: '按期关闭 = 关闭（或实际完成）日期不晚于计划完成日期；逾期按今天判定，计划日 = 今天不算逾期',
    },
    {
      key: 'apH',
      label: '高 AP 闭环率',
      value: formatRate(kpi.apH.hClosureRate),
      sub: `${kpi.apH.hClosed}/${kpi.apH.hCount} 条 H 级已闭环`,
      hint: 'AP = H 的条目中，措施已完成/已关闭，或验证状态为「已验证有效」的比例',
    },
    {
      key: 'review',
      label: '复审及时率',
      value: formatRate(kpi.review.reviewOnTimeRate),
      sub: `已处理 ${kpi.review.dueHandled}/${kpi.review.dueCount} · 逾期 ${kpi.review.dueOverdue} 条`,
      hint: '复审已到期（作废 / 归档不计）的条目中，已处理（已修订 / 评审中 / 草稿）的比例',
    },
    {
      key: 'reviewAlert',
      label: '复审到期提醒',
      value: String(alerts.total),
      sub: `已到期 ${alerts.due.length} 条 · ${alerts.warnDays} 天内到期 ${alerts.soon.length} 条`,
      hint: '按复审矩阵（min(层级基础周期, AP 覆盖周期)）判定的下次复审日期；作废 / 归档不计',
    },
    {
      key: 'chains',
      label: '失效链归组',
      value: `${kpi.chains.groups} 组`,
      sub: `链 ${kpi.chains.chains} 条 · 多链组 ${kpi.chains.multiChainGroups} 组 · 均 ${kpi.chains.avgChainsPerGroup ?? '—'} 条/组`,
      hint: '同一来源条目（归组键）的多条失效链合并为一组；未归组的条目按一条一组统计',
    },
    {
      key: 'problems',
      label: '数据质量问题数',
      value: String(kpi.problemsTotal),
      sub: `逾期措施 ${kpi.problems.overdueActions} · 逾期复审 ${kpi.problems.overdueReview} · 字段不全 ${kpi.incompleteCount} · 缺来源 ${kpi.problems.missingSource} · 重复 ${kpi.problems.duplicates}`,
      hint: '四类问题合计：逾期措施 + 逾期复审 + 缺来源 + 重复条目（字段不完整另列）',
    },
  ];

  const problems: Array<{ key: ProblemKey; label: string; count: number; hint: string; ids: string[] }> = [
    {
      key: 'overdueActions',
      label: '逾期措施',
      count: kpi.problems.overdueActions,
      hint: '计划完成日期已过，但措施未完成 / 未关闭',
      ids: kpi.problemIds.overdueActions,
    },
    {
      key: 'overdueReview',
      label: '逾期复审',
      count: kpi.problems.overdueReview,
      hint: '复审已到期仍处于已发布 / 应用中 / 待复审',
      ids: kpi.problemIds.overdueReview,
    },
    {
      key: 'incomplete',
      label: '字段不完整',
      count: kpi.incompleteCount,
      hint: `必填字段缺失：${requiredLabels}`,
      ids: kpi.incompleteIds.slice(0, PROBLEM_LIST_LIMIT),
    },
    {
      key: 'missingSource',
      label: '缺来源',
      count: kpi.problems.missingSource,
      hint: '来源（sourceRef）与来源工作表（sourceSheet）均为空',
      ids: kpi.problemIds.missingSource,
    },
    {
      key: 'duplicates',
      label: '重复条目',
      count: kpi.problems.duplicates,
      hint: '同机种 + 部件 + 失效模式 + 原因视为重复（保留首条，其余计入）',
      ids: kpi.problemIds.duplicates,
    },
  ];

  return (
    <div className="settings-card fmea-kpi">
      <div className="fmea-kpi-head">
        <h3>KPI 看板</h3>
        <span className="fmea-kpi-scope" title="口径：按当前筛选后的可见条目统计（密级过滤后）">
          口径：当前筛选 · {kpi.total} 条
        </span>
        <label className="fmea-kpi-window" title="只影响「案例回流」统计，不影响其它指标">
          案例窗口
          <select value={months} onChange={(e) => setMonths(Number(e.target.value))}>
            {MONTH_OPTIONS.map((m) => (
              <option key={m} value={m}>
                近 {m} 个月
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn-ghost sm"
          onClick={() => onExport(kpiToCsv(kpi), `FMEA-KPI-${dateStamp()}.csv`)}
          disabled={kpi.total === 0}
          title="导出为两列 CSV（指标 / 数值，含分布区段）"
        >
          导出 KPI
        </button>
        <button type="button" className="btn-link" onClick={onClose}>
          关闭
        </button>
      </div>

      {kpi.total === 0 ? (
        <div className="empty-hint">暂无可统计条目</div>
      ) : (
        <>
          <div className="fmea-kpi-grid">
            {cards.map((c) => (
              <div className="fmea-kpi-item" key={c.key} title={c.hint}>
                <div className="fmea-kpi-item-label">{c.label}</div>
                <div className="fmea-kpi-item-value">{c.value}</div>
                <div className="fmea-kpi-item-sub">{c.sub}</div>
              </div>
            ))}
          </div>

          <div className="fmea-kpi-dists">
            <DistributionBars title="按层级" data={kpi.byLayer} />
            <DistributionBars title="按状态" data={kpi.byStatus} />
            <DistributionBars title="按 AP" data={kpi.byAp} />
            <DistributionBars title="按条目类型" data={kpi.byEntryType} />
          </div>

          <div className="fmea-kpi-problems">
            <div className="fmea-kpi-dist-title">数据质量问题</div>
            {problems.map((p) => (
              <div className="fmea-kpi-problem" key={p.key} title={p.hint}>
                <span className="fmea-kpi-problem-label">{p.label}</span>
                <b className={p.count > 0 ? 'fmea-kpi-problem-num warn' : 'fmea-kpi-problem-num'}>
                  {p.count}
                </b>
                <span className="fmea-kpi-problem-hint">{p.hint}</span>
                {p.ids.length > 0 && (
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setOpenProblem(openProblem === p.key ? null : p.key)}
                  >
                    {openProblem === p.key ? '收起清单' : `查看清单（${p.ids.length}）`}
                  </button>
                )}
                {openProblem === p.key && (
                  <div className="fmea-kpi-problem-ids">
                    {p.ids.map((id) =>
                      onSelect ? (
                        <button
                          type="button"
                          className="fmea-kpi-id"
                          key={id}
                          onClick={() => onSelect(id)}
                          title={`定位到 ${id}`}
                        >
                          {id}
                        </button>
                      ) : (
                        <span className="fmea-kpi-id" key={id}>
                          {id}
                        </span>
                      ),
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
