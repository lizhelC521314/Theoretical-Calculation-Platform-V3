/**
 * 材料数据处理
 *
 * 把单轴拉伸的「工程应力-工程应变(%)」原始数据换算为真实应力-应变、
 * 真实塑性应变与损伤参数，并可一键写入材料库（工程塑料 / conventional）。
 *
 * 计算内核见 src/material/tensile.ts（移植自材料数据处理 V5），本页只负责
 * 读表、展示与入库，不重复实现算法。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type CtrUser } from '@app/api';
import { PageShell } from '../components/PageShell';
import { MaterialCurvePlot } from '../components/MaterialCurvePlot';
import { IS_STANDARD } from '../edition';
import {
  buildMaterialRecord,
  CURVE_LABEL,
  emptyDraft,
  MATERIAL_FIELDS,
  materialFileName,
  parseMaterialRecord,
  validateMaterialDraft,
  type MaterialCurveKey,
  type MaterialDraft,
  type MaterialRecord,
} from '../report/material';
import {
  applyReplacement,
  defaultReplaceChecks,
  matchReplaceable,
  REPLACE_CURVE_KEYS,
  REPLACE_VALUE_KEYS,
} from '../material/replace';
import {
  DEFAULT_E_WARN_PERCENT,
  DEFAULT_FIT_END,
  DEFAULT_FIT_START,
  DEFAULT_LC,
  DEFAULT_OFFSET,
  readPairsFromRows,
  runTensile,
  type TensileResult,
} from '../material/tensile';

interface Props {
  user: CtrUser;
}

/** 数值 → 表单字符串：保留有效数字并去掉浮点噪声 */
function numText(v: number | null | undefined, digits = 15): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '';
  return String(Number(v.toPrecision(digits)));
}

function fixed(v: number, digits = 3): string {
  return Number.isFinite(v) ? v.toFixed(digits) : '—';
}

const ENGINEERING_KEY: MaterialCurveKey = 'engineeringStressStrainCurve';
const TRUE_KEY: MaterialCurveKey = 'stressStrainCurve';
const PLASTIC_KEY: MaterialCurveKey = 'plasticStressStrainCurve';

/** 可替换数值参数的中文标签（与「材料数据导入」字段名一致） */
const VALUE_LABEL: Record<string, string> = {};
for (const f of MATERIAL_FIELDS.conventional) {
  VALUE_LABEL[f.key] = f.unit ? `${f.label} / ${f.unit}` : f.label;
}

interface ReplaceCandidate {
  fileName: string;
  record: MaterialRecord;
}

export function MaterialProcessPage({ user }: Props) {
  const [fileName, setFileName] = useState('');
  const [sheetName, setSheetName] = useState('');
  const [pairs, setPairs] = useState<ReturnType<typeof readPairsFromRows>['pairs']>([]);
  const [skippedNonNumeric, setSkippedNonNumeric] = useState(0);
  const [result, setResult] = useState<TensileResult | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');
  const [writeError, setWriteError] = useState('');
  const [writing, setWriting] = useState(false);

  const [eText, setEText] = useState('');
  const [offsetText, setOffsetText] = useState(String(DEFAULT_OFFSET));
  const [warnText, setWarnText] = useState(String(DEFAULT_E_WARN_PERCENT));
  const [lcText, setLcText] = useState(String(DEFAULT_LC));
  const [zeroFirst, setZeroFirst] = useState(true);

  const [grade, setGrade] = useState('');
  const [series, setSeries] = useState('');
  const [temperature, setTemperature] = useState('23');
  const [supplier, setSupplier] = useState('');
  const [state, setState] = useState<'wet' | 'dry'>('wet');
  const [direction, setDirection] = useState('');
  const [overwrite, setOverwrite] = useState(false);

  const [candidates, setCandidates] = useState<ReplaceCandidate[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [replaceChecks, setReplaceChecks] = useState<Record<string, boolean>>({});
  const [applied, setApplied] = useState<{
    fileName: string;
    record: MaterialRecord;
    checks: Record<string, boolean>;
  } | null>(null);

  const [existing, setExisting] = useState<Array<{ name: string; fullPath: string }>>([]);

  /** 读取材料库现有文件名，用于同名冲突提示 */
  const refreshExisting = useCallback(async () => {
    try {
      const res = await api.db.list({ libType: 'material' });
      setExisting(res.ok ? (res.files || []).map((f) => ({ name: f.name, fullPath: f.fullPath })) : []);
    } catch {
      setExisting([]);
    }
  }, []);

  useEffect(() => {
    void refreshExisting();
  }, [refreshExisting]);

  /** 按当前参数重新计算 */
  const compute = useCallback((pairs: ReturnType<typeof readPairsFromRows>['pairs'], skipped: number) => {
    try {
      const res = runTensile(pairs, {
        EInput: eText.trim() === '' ? null : Number(eText),
        offset: Number(offsetText),
        eWarnPercent: Number(warnText),
        fitStart: DEFAULT_FIT_START,
        fitEnd: DEFAULT_FIT_END,
        zeroFirst,
        Lc: Number(lcText),
        skippedNonNumeric: skipped,
      });
      setResult(res);
      setError('');
    } catch (err) {
      setResult(null);
      setError(`计算失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [eText, offsetText, warnText, zeroFirst, lcText]);

  /** 读取原始 Excel 并计算 */
  const pickFile = async (file: File) => {
    setBusy(true);
    setError('');
    setToast('');
    setResult(null);
    try {
      const XLSX = await import('xlsx');
      const data = await file.arrayBuffer();
      const wb = XLSX.read(data, { type: 'array' });
      const first = wb.SheetNames[0];
      const ws = first ? wb.Sheets[first] : null;
      if (!ws) throw new Error('工作簿中没有工作表。');
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null });
      const parsed = readPairsFromRows(rows);
      if (!parsed.pairs.length) throw new Error('前两列没有读到可用的数值数据。');
      setFileName(file.name);
      setSheetName(first || '');
      setPairs(parsed.pairs);
      setSkippedNonNumeric(parsed.skippedNonNumeric);
      setApplied(null);
      setCandidates([]);
      setSelectedFile('');
      compute(parsed.pairs, parsed.skippedNonNumeric);
    } catch (err) {
      setFileName('');
      setSheetName('');
      setPairs([]);
      setSkippedNonNumeric(0);
      setResult(null);
      setError(`读取失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  /** 用当前参数重算（不重新选文件） */
  const recompute = () => {
    if (!pairs.length) return;
    compute(pairs, skippedNonNumeric);
  };

  const rows = result?.rows ?? [];
  const peak = result && result.peakIndex !== null ? rows[result.peakIndex] : null;
  const fracture = result ? rows[result.fractureIndex] : null;

  /** 损伤起始/断裂的真实塑性应变（模型基准，% 数值） */
  const damagePlastic = peak && result ? (peak.et - peak.st / result.E - result.shift) * 100 : null;
  const fracturePlastic =
    fracture && result ? (fracture.et - fracture.st / result.E - result.shift) * 100 : null;
  const uf =
    result && damagePlastic !== null && fracturePlastic !== null
      ? result.Lc * ((fracturePlastic - damagePlastic) / 100)
      : null;

  /** 三条入库曲线（x 为 %，y 为 MPa） */
  const curves = useMemo(() => {
    if (!result) return null;
    const src = fileName || 'tensile.xlsx';
    return {
      engineeringStressStrainCurve: {
        sourceName: src,
        points: result.eng100.map((p) => ({ x: p.x, y: p.y })),
      },
      stressStrainCurve: {
        sourceName: src,
        points: result.true100.map((p) => ({ x: p.x, y: p.y })),
      },
      plasticStressStrainCurve: result.preneck
        ? {
            sourceName: src,
            points: result.preneck.map((p) => ({ x: p.ep * 100, y: p.st })),
          }
        : null,
    };
  }, [result, fileName]);

  const draft = useMemo<MaterialDraft | null>(() => {
    if (!result || !curves || !peak) return null;
    const d = emptyDraft('conventional');
    d.grade = grade.trim();
    d.series = series.trim();
    d.temperature = temperature.trim();
    d.supplier = supplier.trim();
    d.state = state;
    d.direction = direction.trim();
    d.elasticModulus = numText(result.E);
    d.tensileStrength = numText(result.rows[result.engPeakIndex].s);
    d.yieldStrength = numText(result.yieldEngStress);
    d.failureStrain = numText(result.rows[result.fractureIndex].pct);
    d.damageOnsetStrain = numText(damagePlastic);
    d.plasticFractureStrain = numText(fracturePlastic);
    d.engineeringStressStrainCurve = curves.engineeringStressStrainCurve;
    d.stressStrainCurve = curves.stressStrainCurve;
    d.plasticStressStrainCurve = curves.plasticStressStrainCurve;
    // 材料参数替换：数值空值保持不变，曲线整体覆盖（见 src/material/replace.ts）
    return applied ? applyReplacement(d, applied.record, applied.checks) : d;
  }, [result, curves, peak, grade, series, temperature, supplier, state, direction, damagePlastic, fracturePlastic, applied]);

  const validation = useMemo(
    () => (draft ? validateMaterialDraft(draft) : null),
    [draft],
  );

  const targetName = useMemo(() => {
    const t = Number(temperature);
    if (!grade.trim() || !series.trim() || !Number.isFinite(t)) return '';
    return materialFileName(grade.trim(), series.trim(), t, supplier.trim());
  }, [grade, series, temperature, supplier]);

  const conflict = useMemo(
    () => !!targetName && existing.some((f) => f.name.toLowerCase() === targetName.toLowerCase()),
    [existing, targetName],
  );

  const canWrite =
    !!draft && !!targetName && !!validation && validation.errors.length === 0 && !writing;

  const readExistingRecord = async (name: string) => {
    const file = existing.find((f) => f.name.toLowerCase() === name.toLowerCase());
    if (!file) return null;
    const res = await api.db.readText({ fullPath: file.fullPath });
    return res.ok && res.text ? parseMaterialRecord(res.text) : null;
  };

  const writeToLibrary = async () => {
    if (!draft || !targetName || !validation || validation.errors.length) return;
    if (!peak) {
      setWriteError('未检测到工程应力峰值（颈缩点），无法生成颈缩前塑性曲线，不能入库。');
      return;
    }
    if (conflict && !overwrite) {
      setWriteError(`材料库中已存在同名记录 ${targetName}，如确认覆盖请勾选“覆盖同名记录”。`);
      return;
    }
    setWriting(true);
    setWriteError('');
    setToast('');
    try {
      const previous = conflict ? await readExistingRecord(targetName) : null;
      const record = buildMaterialRecord(draft, {
        username: user.username,
        displayName: user.displayName,
        previous,
      });
      const res = await api.material.write({
        record,
        fileName: targetName,
        overwrite: overwrite && conflict,
      });
      if (!res.ok) {
        setWriteError(res.message || '写入材料库失败。');
        return;
      }
      setToast(`已写入材料库：${targetName}`);
      await refreshExisting();
    } catch (err) {
      setWriteError(`写入异常：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setWriting(false);
    }
  };

  /** 检索材料库中「牌号/系列号/供应商/温度」完全一致的记录 */
  const searchReplaceable = async () => {
    setSearching(true);
    setSearchError('');
    setCandidates([]);
    setSelectedFile('');
    try {
      const listed = await api.db.list({ libType: 'material' });
      if (!listed.ok) throw new Error(listed.message || '无法读取材料库');
      const query = { grade, series, supplier, temperature };
      const found: ReplaceCandidate[] = [];
      for (const f of listed.files || []) {
        const res = await api.db.readText({ fullPath: f.fullPath });
        if (!res.ok || !res.text) continue;
        const record = parseMaterialRecord(res.text);
        if (record && matchReplaceable(record, query)) found.push({ fileName: f.name, record });
      }
      setCandidates(found);
      if (!found.length) setSearchError('未找到牌号、系列号、供应商、温度完全一致的材料。');
    } catch (err) {
      setSearchError(`检索失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSearching(false);
    }
  };

  const selectCandidate = (c: ReplaceCandidate) => {
    setSelectedFile(c.fileName);
    setReplaceChecks(defaultReplaceChecks(c.record));
  };

  const selected = candidates.find((c) => c.fileName === selectedFile)?.record ?? null;

  const applyNow = () => {
    if (!selected || !selectedFile) return;
    setApplied({ fileName: selectedFile, record: selected, checks: { ...replaceChecks } });
    setToast(`已应用来自 ${selectedFile} 的材料参数替换`);
  };

  const candidateNumber = (key: string): number | null => {
    if (!selected) return null;
    const v = (selected as unknown as Record<string, unknown>)[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };

  const warningList = result?.warnings ?? [];
  const issueList = validation ? [...validation.errors, ...validation.warnings] : [];

  return (
    <PageShell
      mode="scroll"
      className="test-page"
      toolbar={
        <div className="lib-toolbar">
          <label className={busy ? 'btn-primary sm disabled' : 'btn-primary sm'}>
            选择原始 Excel
            <input
              type="file"
              accept=".xlsx,.xls"
              hidden
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void pickFile(f);
              }}
            />
          </label>
          <button className="btn-ghost sm" onClick={recompute} disabled={!fileName || busy}>
            重新计算
          </button>
          <span className="lib-count">
            {fileName ? `已读取：${fileName}${sheetName ? ` / ${sheetName}` : ''}` : '第1列工程应变(%)，第2列工程应力(MPa)，从开始到断裂的完整曲线'}
          </span>
        </div>
      }
      footer={
        <div className="mat-form-actions">
          <button className="btn-primary" onClick={writeToLibrary} disabled={!canWrite || IS_STANDARD}>
            写入材料库
          </button>
          <span className="tp-note">
            {IS_STANDARD
              ? '标准版为只读，不能写入材料库。'
              : targetName
                ? `目标文件：${targetName}${conflict ? '（已存在，需勾选覆盖）' : ''}`
                : '填写牌号、系列号与温度后生成目标文件名。'}
          </span>
        </div>
      }
    >
      {error ? <div className="login-error">{error}</div> : null}
      {writeError ? <div className="login-error">{writeError}</div> : null}
      {toast ? <div className="lib-count">{toast}</div> : null}

      <section className="tp-card">
        <h3>计算参数</h3>
        <div className="mat-form-grid">
          <label className="field">
            <span>弹性模量 / MPa（留空自动拟合）</span>
            <input value={eText} onChange={(e) => setEText(e.target.value)} placeholder="如 2863" />
          </label>
          <label className="field">
            <span>弹性模量报警阈值 / %</span>
            <input value={warnText} onChange={(e) => setWarnText(e.target.value)} />
          </label>
          <label className="field">
            <span>0.2% 偏移量</span>
            <input value={offsetText} onChange={(e) => setOffsetText(e.target.value)} />
          </label>
          <label className="field">
            <span>特征长度 Lc / mm</span>
            <input value={lcText} onChange={(e) => setLcText(e.target.value)} />
          </label>
          <label className="field">
            <span>塑性应变首点归零</span>
            <select value={zeroFirst ? 'yes' : 'no'} onChange={(e) => setZeroFirst(e.target.value === 'yes')}>
              <option value="yes">是（推荐）</option>
              <option value="no">否</option>
            </select>
          </label>
        </div>
        <p className="tp-note">
          拟合区间固定为工程应变 {(DEFAULT_FIT_START * 100).toFixed(3)}%~{(DEFAULT_FIT_END * 100).toFixed(3)}%
          的弦线模量；输入 E 后仍会与拟合值比较，超过阈值只报警、不替换。
        </p>
      </section>

      {result ? (
        <>
          <section className="tp-card">
            <h3>关键结果</h3>
            <div className="mat-detail-grid">
              <div className="mat-detail-item">
                <span>弹性模量（采用）/ MPa</span>
                <b>{fixed(result.E, 2)}</b>
              </div>
              <div className="mat-detail-item">
                <span>弹性模量（拟合）/ MPa</span>
                <b>{result.fit ? fixed(result.fit.E, 2) : '失败'}</b>
              </div>
              <div className="mat-detail-item">
                <span>工程抗拉强度 / MPa</span>
                <b>{fixed(rows[result.engPeakIndex].s, 3)}</b>
              </div>
              <div className="mat-detail-item">
                <span>工程屈服强度 / MPa</span>
                <b>{fixed(result.yieldEngStress, 3)}</b>
              </div>
              <div className="mat-detail-item">
                <span>损伤开始应变 / %</span>
                <b>{damagePlastic === null ? '未检测到峰值' : fixed(damagePlastic, 4)}</b>
              </div>
              <div className="mat-detail-item">
                <span>塑性断裂应变 / %</span>
                <b>{fracturePlastic === null ? '—' : fixed(fracturePlastic, 4)}</b>
              </div>
              <div className="mat-detail-item">
                <span>工程断裂应变 / %</span>
                <b>{fracture ? fixed(fracture.pct, 4) : '—'}</b>
              </div>
              <div className="mat-detail-item">
                <span>损伤演化位移 u_f / mm</span>
                <b>{uf === null ? '未计算' : fixed(uf, 6)}</b>
              </div>
            </div>
            <p className="tp-note">
              损伤开始应变按工程应力峰值（颈缩点）确定；全曲线真实应力峰值
              {result.truePeakIndex !== null ? `为 ${fixed(rows[result.truePeakIndex].st, 3)} MPa` : '未计算'}
              ，仅作参考，不等于 UTS，也不作为损伤开始应变。
            </p>
          </section>

          <section className="tp-card">
            <h3>曲线预览</h3>
            <div className="mat-edit-curves">
              {curves ? (
                <>
                  <div className="mat-edit-curve">
                    <div className="mat-edit-curve-head">
                      <strong>{CURVE_LABEL[ENGINEERING_KEY]}</strong>
                      <span className="mat-curve-status ok">{curves.engineeringStressStrainCurve.points.length} 点</span>
                    </div>
                    <MaterialCurvePlot curve={curves.engineeringStressStrainCurve} kind={ENGINEERING_KEY} />
                  </div>
                  <div className="mat-edit-curve">
                    <div className="mat-edit-curve-head">
                      <strong>{CURVE_LABEL[TRUE_KEY]}</strong>
                      <span className="mat-curve-status ok">{curves.stressStrainCurve.points.length} 点</span>
                    </div>
                    <MaterialCurvePlot curve={curves.stressStrainCurve} kind={TRUE_KEY} />
                  </div>
                  <div className="mat-edit-curve">
                    <div className="mat-edit-curve-head">
                      <strong>{CURVE_LABEL[PLASTIC_KEY]}</strong>
                      <span className="mat-curve-status ok">
                        {curves.plasticStressStrainCurve ? `${curves.plasticStressStrainCurve.points.length} 点` : '未生成'}
                      </span>
                    </div>
                    <MaterialCurvePlot curve={curves.plasticStressStrainCurve} kind={PLASTIC_KEY} />
                  </div>
                </>
              ) : null}
            </div>
            <p className="tp-note">
              塑性曲线取「屈服→工程应力峰值（颈缩点）」50 点，与 Abaqus Plastic 口径一致；
              含峰后的全曲线不在本页入库。
            </p>
          </section>

          <section className="tp-card">
            <h3>写入材料库</h3>
            <div className="mat-form-grid">
              <label className="field">
                <span>牌号（必填）</span>
                <input value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="如 PA66-GF30" />
              </label>
              <label className="field">
                <span>系列号（必填）</span>
                <input value={series} onChange={(e) => setSeries(e.target.value)} placeholder="如 工程塑料拉伸" />
              </label>
              <label className="field">
                <span>温度（℃，必填）</span>
                <input value={temperature} onChange={(e) => setTemperature(e.target.value)} />
              </label>
              <label className="field">
                <span>供应商</span>
                <input value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="选填" />
              </label>
              <label className="field">
                <span>状态</span>
                <select value={state} onChange={(e) => setState(e.target.value === 'dry' ? 'dry' : 'wet')}>
                  <option value="wet">湿态</option>
                  <option value="dry">干态</option>
                </select>
              </label>
              <label className="field">
                <span>方向（°）</span>
                <input value={direction} onChange={(e) => setDirection(e.target.value)} placeholder="选填，如 0 / 45 / 90" />
              </label>
            </div>
            <p className="tp-note">
              将写入：弹性模量、工程抗拉强度、工程屈服强度、损伤开始应变、塑性断裂应变、工程断裂应变，
              以及工程/真实/颈缩前塑性三条曲线（应变均以 % 存储）。
            </p>
            {conflict ? (
              <label className="tp-note">
                <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
                {' '}覆盖同名记录
              </label>
            ) : null}
            {issueList.length ? (
              <div className="mat-edit-issues">
                {issueList.map((issue, i) => (
                  <div key={`${issue.field}-${i}`}>
                    {issue.level === 'error' ? '错误' : '提示'}：{issue.message}
                  </div>
                ))}
              </div>
            ) : null}
          </section>

          <section className="tp-card">
            <h3>材料参数替换</h3>
            <p className="tp-note">
              按「牌号、系列号、供应商、温度」完全一致检索材料库已有记录，勾选要替换的参数后点击「应用替换」。
              数值参数：候选为空则保持当前值不变；曲线参数：候选非空则整体覆盖（旧曲线点全部抹掉，写入新曲线）。
            </p>
            <div className="mat-form-actions">
              <button
                className="btn-ghost sm"
                onClick={() => void searchReplaceable()}
                disabled={searching || !grade.trim() || !series.trim() || !Number.isFinite(Number(temperature))}
              >
                {searching ? '检索中…' : '检索可替换材料'}
              </button>
              {applied ? (
                <button className="btn-ghost sm" onClick={() => setApplied(null)}>清除替换</button>
              ) : null}
            </div>
            {searchError ? <div className="login-error">{searchError}</div> : null}
            {candidates.length ? (
              <div className="tp-candidates">
                {candidates.map((c) => (
                  <label key={c.fileName} className="tp-candidate">
                    <input
                      type="radio"
                      name="replace-candidate"
                      checked={selectedFile === c.fileName}
                      onChange={() => selectCandidate(c)}
                    />
                    <span>
                      {c.fileName}
                      {`（${c.record.state === 'dry' ? '干态' : '湿态'}${c.record.direction !== null ? `，方向 ${c.record.direction}°` : ''}）`}
                    </span>
                  </label>
                ))}
              </div>
            ) : null}
            {selected ? (
              <>
                <table className="tp-replace-table">
                  <thead>
                    <tr><th>参数</th><th>当前值</th><th>候选值</th><th>替换</th></tr>
                  </thead>
                  <tbody>
                    {REPLACE_VALUE_KEYS.map((key) => {
                      const cv = candidateNumber(key);
                      return (
                        <tr key={key}>
                          <td>{VALUE_LABEL[key] || key}</td>
                          <td>{draft?.[key] || '—'}</td>
                          <td>{cv === null ? '空（保持不变）' : String(cv)}</td>
                          <td>
                            <input
                              type="checkbox"
                              disabled={cv === null}
                              checked={!!replaceChecks[key] && cv !== null}
                              onChange={(e) => setReplaceChecks((prev) => ({ ...prev, [key]: e.target.checked }))}
                            />
                          </td>
                        </tr>
                      );
                    })}
                    {REPLACE_CURVE_KEYS.map((key) => {
                      const cc = selected[key];
                      const has = !!cc && cc.points.length > 0;
                      const cur = draft?.[key];
                      return (
                        <tr key={key}>
                          <td>{CURVE_LABEL[key]}</td>
                          <td>{cur && cur.points.length ? `${cur.points.length} 点` : '—'}</td>
                          <td>{has ? `${cc!.points.length} 点（整体覆盖）` : '空（保持不变）'}</td>
                          <td>
                            <input
                              type="checkbox"
                              disabled={!has}
                              checked={!!replaceChecks[key] && has}
                              onChange={(e) => setReplaceChecks((prev) => ({ ...prev, [key]: e.target.checked }))}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="mat-form-actions">
                  <button className="btn-primary sm" onClick={applyNow}>应用替换</button>
                </div>
              </>
            ) : null}
            {applied ? (
              <p className="tp-note">
                已应用来自 {applied.fileName} 的替换；「关键结果」卡片为曲线计算原值，最终入库值以本表「当前值」为准。
              </p>
            ) : null}
          </section>

          <section className="tp-card">
            <h3>警告（{warningList.length}）</h3>
            {warningList.length ? (
              <ul className="tp-warn-list">
                {warningList.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            ) : (
              <p className="tp-note">无警告。</p>
            )}
          </section>
        </>
      ) : (
        <section className="tp-card">
          <h3>使用说明</h3>
          <ul className="tp-warn-list">
            <li>第 1 列：工程应变，单位 %（如 4.75 表示 4.75%）。</li>
            <li>第 2 列：工程应力，单位 MPa。</li>
            <li>输入应为从开始到断裂的完整曲线；末尾零应力段与负应力点会被剔除。</li>
            <li>未检测到工程应力峰值后的下降段时，无法生成损伤开始应变与颈缩前塑性曲线。</li>
            <li>所有曲线与材料库中的应变均以 % 存储；填入 Abaqus 前请除以 100。</li>
          </ul>
        </section>
      )}
    </PageShell>
  );
}
