/**
 * INP 材料检查与回写：与独立 CAE-AI 启动器（cae_ai_gui.ps1）逐条对应。
 *
 *   testInpMaterials  ←→ Test-InpMaterials：扫描 *MATERIAL / *ELASTIC / *DENSITY 与各截面（单元组），
 *                        检查材料是否定义、是否含密度与刚度（模态分析必需）
 *   writeInpMaterials ←→ Set-InpMaterials：把界面改过的 E / ν / ρ 写回 INP（首次备份 .caeai-bak），写后回读校验
 *   removeInpElements ←→ Remove-InpElements：删除错误单元并清理 *ELSET 引用
 *
 * 写回时不重新编码整份文件：只有被改动的行是纯 ASCII 数字，直接替换该行字节，
 * 其余行保留原始字节，因此中文节点名 / 集合名与 GBK、UTF-8 编码都不会被破坏。
 */
const fs = require('node:fs');

/** 数值格式化（对应 PowerShell ToString('G6')） */
function fmtNum(v) {
  if (v === null || v === undefined || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return String(Number(n.toPrecision(6)));
}

/** 探测 INP 编码：BOM → 无 BOM 合法 UTF-8 → 系统默认（中文 Windows 即 GBK） */
function detectEncoding(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { encoding: 'utf-8', bom: 3 };
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { encoding: 'utf-8', bom: 0 };
  } catch {
    return { encoding: 'gbk', bom: 0 };
  }
}

function decode(buf, encoding) {
  try {
    return new TextDecoder(encoding).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}

/** 按字节切行（保留每行原始字节，含行尾） */
function splitRawLines(buf) {
  const out = [];
  let start = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0a) {
      out.push(buf.subarray(start, i + 1));
      start = i + 1;
    }
  }
  if (start < buf.length) out.push(buf.subarray(start));
  return out;
}

function eolOf(raw) {
  if (raw.length >= 2 && raw[raw.length - 2] === 0x0d && raw[raw.length - 1] === 0x0a) return '\r\n';
  if (raw.length >= 1 && raw[raw.length - 1] === 0x0a) return '\n';
  return '';
}

/** 只读文本行：用于检查（不解码写回） */
function readTextLines(filePath) {
  const buf = fs.readFileSync(filePath);
  const { encoding, bom } = detectEncoding(buf);
  return decode(buf.subarray(bom), encoding)
    .split('\n')
    .map((t) => (t.endsWith('\r') ? t.slice(0, -1) : t));
}

/**
 * 可写行：每行保留原始字节与行尾，改动过的行 raw=null（写回时按新文本 + 原行尾重建）。
 * 只在需要写回时使用，行数必须与文本行一致。
 */
function readEditableLines(filePath) {
  const buf = fs.readFileSync(filePath);
  const { encoding, bom } = detectEncoding(buf);
  const body = buf.subarray(bom);
  const texts = decode(body, encoding)
    .split('\n')
    .map((t) => (t.endsWith('\r') ? t.slice(0, -1) : t));
  const raws = splitRawLines(body);
  if (texts.length === raws.length + 1 && texts[texts.length - 1] === '') texts.pop();
  if (texts.length !== raws.length) {
    throw new Error('INP 行分隔方式无法识别，请检查文件是否被其它程序改写');
  }
  const entries = texts.map((text, i) => ({ text, raw: raws[i], eol: eolOf(raws[i]) }));
  const firstEol = entries.find((e) => e.eol) ? entries.find((e) => e.eol).eol : '\r\n';
  return { entries, bomBuf: bom ? Buffer.from(buf.subarray(0, bom)) : null, defaultEol: firstEol };
}

function writeEditableLines(filePath, { entries, bomBuf, defaultEol }) {
  const chunks = [];
  if (bomBuf) chunks.push(bomBuf);
  for (const e of entries) {
    if (e.raw) chunks.push(e.raw);
    else chunks.push(Buffer.from(e.text + (e.eol === undefined ? defaultEol : e.eol), 'latin1'));
  }
  fs.writeFileSync(filePath, Buffer.concat(chunks));
}

/** 材料块结束关键字：*MATERIAL 之后遇到结构类关键字即认为材料块结束 */
const BLOCK_END_PAT = /^(PART|END PART|ASSEMBLY|END ASSEMBLY|INSTANCE|END INSTANCE|STEP|END STEP|NSET|ELSET|NODE|ELEMENT|HEADING|INCLUDE|SYSTEM|OUTPUT|BOUNDARY|CLOAD|DLOAD|TIE|EQUATION|RESTART|PREPRINT|AMPLITUDE|INITIAL CONDITIONS|[A-Z ]*SECTION|SURFACE[ A-Z]*|CONTACT[ A-Z]*)$/;

/**
 * 检查 INP 材料与各单元组的材料属性。
 * 返回 { errors, warns, detail, materials: [{ name, e, nu, rho, density, stiff }] }
 */
function testInpMaterials(filePath) {
  const lines = readTextLines(filePath);
  const mats = new Map();
  const secs = [];
  const elsets = new Set();
  let curMat = '';
  let curKw = '';
  let curElsetNamed = false;
  let lineNo = 0;

  for (const raw of lines) {
    lineNo++;
    const t = raw.trim();
    if (t === '') continue;
    if (t.startsWith('**')) continue;
    if (t.startsWith('*')) {
      const seg = t.substring(1).split(',');
      curKw = String(seg[0] || '').trim().toUpperCase();
      const attrs = {};
      for (let k = 1; k < seg.length; k++) {
        const m = seg[k].trim().match(/^([A-Za-z][A-Za-z0-9_\- ]*?)\s*=\s*(.*)$/);
        if (m) attrs[m[1].trim().toUpperCase()] = m[2].trim();
      }
      curElsetNamed = Boolean(attrs.ELSET);
      if (curKw === 'MATERIAL') {
        curMat = String(attrs.NAME || '');
        if (curMat && !mats.has(curMat)) {
          mats.set(curMat, { rho: null, e: null, nu: null, density: false, stiff: false, line: lineNo });
        }
      } else if (/^[A-Z][A-Z ]*SECTION$/.test(curKw)) {
        secs.push({ kind: curKw, elset: String(attrs.ELSET || ''), material: String(attrs.MATERIAL || ''), line: lineNo });
      } else if (curKw === 'ELSET' || curKw === 'ELEMENT') {
        if (attrs.ELSET) elsets.add(String(attrs.ELSET));
      } else if (curMat && mats.has(curMat)) {
        // 刚度类本构：线弹性或超弹性等，任一存在即视为可做模态
        if (curKw === 'ELASTIC' || /HYPERELASTIC|HYPERFOAM|USER MATERIAL/.test(curKw)) {
          mats.get(curMat).stiff = true;
        }
      }
      continue;
    }
    // ---- 数据行 ----
    if (curKw === 'DENSITY' && curMat && mats.has(curMat) && !mats.get(curMat).density) {
      const d = parseFloat(t.split(',')[0].trim());
      if (Number.isFinite(d)) {
        mats.get(curMat).rho = d;
        mats.get(curMat).density = true;
      }
    } else if (curKw === 'ELASTIC' && curMat && mats.has(curMat) && mats.get(curMat).e === null) {
      const f = t.split(',');
      const eVal = parseFloat(String(f[0] || '').trim());
      if (f.length >= 2 && Number.isFinite(eVal)) {
        const nuVal = parseFloat(String(f[1] || '').trim());
        mats.get(curMat).e = eVal;
        mats.get(curMat).nu = Number.isFinite(nuVal) ? nuVal : 0;
      }
    } else if (curKw === 'ELSET' && !curElsetNamed) {
      // 无 ELSET= 参数时，数据行为“集合的集合”名称
      const n = t.split(',')[0].trim();
      if (n) elsets.add(n);
    }
  }

  const matNames = [...mats.keys()].sort();
  const detailLines = [];
  const materials = [];
  let errors = 0;
  let warns = 0;
  detailLines.push(`材料 ${matNames.length} 个，截面（单元组）${secs.length} 个`);
  detailLines.push('');
  for (const nm of matNames) {
    const m = mats.get(nm);
    materials.push({ name: nm, e: m.e, nu: m.nu, rho: m.rho, density: m.density, stiff: m.stiff });
    let desc;
    if (m.e !== null) desc = `E = ${fmtNum(m.e)}，ν = ${fmtNum(m.nu)}`;
    else desc = '未见 *ELASTIC（超弹性等本构请人工确认）';
    desc += m.density ? `；ρ = ${fmtNum(m.rho)}` : '；无密度';
    detailLines.push(`[材料] ${nm}：${desc}`);
  }
  detailLines.push('');

  const usedMats = new Set();
  for (const s of secs) {
    let tag = `${s.kind}（第 ${s.line} 行）`;
    tag += s.elset ? ` 单元组 ${s.elset}` : ' 未指定 ELSET';
    if (!s.material) {
      detailLines.push(`[错误] ${tag}：未指定 MATERIAL`);
      errors++;
      continue;
    }
    tag += ` 材料 ${s.material}`;
    if (!mats.has(s.material)) {
      detailLines.push(`[错误] ${tag}：材料未在 *MATERIAL 中定义`);
      errors++;
      continue;
    }
    usedMats.add(s.material);
    const m = mats.get(s.material);
    const bad = [];
    if (!m.density) bad.push('缺 *DENSITY');
    if (!m.stiff) bad.push('缺刚度（*ELASTIC 等）');
    if (bad.length > 0) {
      detailLines.push(`[错误] ${tag}：${bad.join('，')}`);
      errors++;
    } else {
      detailLines.push(`[OK] ${tag}`);
    }
    if (s.elset && !elsets.has(s.elset)) {
      detailLines.push(`[警告] ${s.elset} 未在 *ELSET/*ELEMENT 中找到定义`);
      warns++;
    }
  }
  for (const nm of matNames) {
    if (!usedMats.has(nm)) {
      detailLines.push(`[警告] 材料 ${nm} 未被任何截面引用`);
      warns++;
    }
  }
  if (secs.length === 0) {
    detailLines.push('[错误] 未找到 *SOLID SECTION / *SHELL SECTION 等截面定义，无法确认单元组材料');
    errors++;
  }

  return { errors, warns, detail: detailLines.join('\r\n') + '\r\n', materials };
}

/**
 * 把界面改过的材料参数写回 INP。
 * rows: [{ name, eText, nuText, rhoText }]，空字符串表示该字段未修改。
 * 返回 { changed, backup, mismatches }
 */
function writeInpMaterials(filePath, rows) {
  const doc = readEditableLines(filePath);
  const lines = doc.entries;
  const want = new Map();
  for (const r of rows) want.set(String(r.name), r);

  // 第一遍：定位每个材料块里 *ELASTIC / *DENSITY 的首个数据行与块末尾
  const blocks = [];
  let cur = null;
  let inMat = false;
  let curKw = '';
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].text.trim();
    if (t === '' || t.startsWith('**')) continue;
    if (t.startsWith('*')) {
      const kw = t.substring(1).split(',')[0].trim().toUpperCase();
      if (kw === 'MATERIAL') {
        if (inMat && cur) blocks.push(cur);
        const mm = t.match(/\bNAME\s*=\s*([^,]+)/i);
        cur = { name: mm ? mm[1].trim() : '', elastic: -1, density: -1, last: i };
        inMat = true;
      } else if (inMat && BLOCK_END_PAT.test(kw)) {
        inMat = false;
        blocks.push(cur);
        cur = null;
      }
      curKw = kw;
      continue;
    }
    if (inMat && cur) {
      cur.last = i;
      if (curKw === 'ELASTIC' && cur.elastic < 0) cur.elastic = i;
      else if (curKw === 'DENSITY' && cur.density < 0) cur.density = i;
    }
  }
  if (inMat && cur) blocks.push(cur);

  // 第二遍：改已有数据行；缺失的收集为“在该材料末尾插入”
  const inserts = new Map();
  let changed = 0;
  const setLine = (idx, text) => {
    if (lines[idx].text === text) return;
    lines[idx] = { text, raw: null, eol: lines[idx].eol };
    changed++;
  };
  const addInsert = (at, texts) => {
    if (!inserts.has(at)) inserts.set(at, []);
    for (const t of texts) inserts.get(at).push({ text: t, raw: null, eol: doc.defaultEol });
  };

  for (const b of blocks) {
    if (!want.has(b.name)) continue;
    const r = want.get(b.name);
    const eTxt = String(r.eText || '').trim();
    const nuTxt = String(r.nuText || '').trim();
    const rhoTxt = String(r.rhoText || '').trim();

    if (b.elastic >= 0) {
      if (eTxt || nuTxt) {
        const f = lines[b.elastic].text.split(',');
        let eOut = eTxt || (f[0] ? f[0].trim() : '');
        let nuOut = nuTxt || (f[1] ? f[1].trim() : '');
        if (!eOut) eOut = '0';
        if (!nuOut) nuOut = '0.3';
        let newLine = `${eOut}, ${nuOut}`;
        if (f.length > 2) newLine += ',' + f.slice(2).join(',');
        setLine(b.elastic, newLine);
      }
    } else if (eTxt) {
      addInsert(b.last + 1, ['*ELASTIC', `${eTxt}, ${nuTxt || '0.3'}`]);
      changed++;
    }

    if (b.density >= 0) {
      if (rhoTxt) {
        const f = lines[b.density].text.split(',');
        let newLine = rhoTxt;
        if (f.length > 1) newLine += ',' + f.slice(1).join(',');
        setLine(b.density, newLine);
      }
    } else if (rhoTxt) {
      addInsert(b.last + 1, ['*DENSITY', `${rhoTxt},`]);
      changed++;
    }
  }
  if (changed <= 0) return { changed: 0, backup: '', mismatches: [] };

  // 从后往前插入，避免行号错位
  for (const at of [...inserts.keys()].sort((a, b) => b - a)) {
    lines.splice(at, 0, ...inserts.get(at));
  }

  const bak = filePath + '.caeai-bak';
  if (!fs.existsSync(bak)) fs.copyFileSync(filePath, bak);
  writeEditableLines(filePath, doc);

  // 写后回读校验：确认新参数确实落到文件里
  const mismatches = [];
  try {
    const chk = testInpMaterials(filePath);
    const got = new Map(chk.materials.map((m) => [String(m.name), m]));
    for (const r of rows) {
      const nm = String(r.name);
      if (!got.has(nm)) {
        mismatches.push(`材料 ${nm} 写入后在 INP 中找不到`);
        continue;
      }
      const m = got.get(nm);
      const pairs = [
        ['E', r.eText, m.e],
        ['ν', r.nuText, m.nu],
        ['ρ', r.rhoText, m.rho],
      ];
      for (const [label, wantText, actual] of pairs) {
        if (!wantText) continue;
        const wantVal = parseFloat(String(wantText));
        if (!Number.isFinite(wantVal)) continue;
        if (actual === null || actual === undefined) {
          mismatches.push(`${nm} 的 ${label} 写入后为空`);
          continue;
        }
        const den = Math.max(Math.abs(wantVal), 1e-30);
        if (Math.abs(Number(actual) - wantVal) / den > 1e-6) {
          mismatches.push(`${nm} 的 ${label}：期望 ${wantText}，文件内为 ${fmtNum(actual)}`);
        }
      }
    }
  } catch {
    /* 回读失败不影响写入结果，交由界面提示 */
  }
  return { changed, backup: bak, mismatches };
}

/**
 * 从 INP 中删除指定部件/编号的错误单元，并清理 *ELSET 引用。
 * 返回 { removed } 或 { removed: 0 } 或 { error: 'generate' }（单元组用 *ELSET, GENERATE 覆盖待删单元）
 */
function removeInpElements(filePath, items) {
  const doc = readEditableLines(filePath);
  const lines = doc.entries;
  const byPart = new Map();
  const all = new Set();
  for (const it of items || []) {
    const label = parseInt(String(it.label), 10);
    if (!Number.isFinite(label) || label <= 0) continue;
    const part = String(it.part || '');
    if (!byPart.has(part)) byPart.set(part, new Set());
    byPart.get(part).add(label);
    all.add(label);
  }
  if (all.size === 0) return { removed: 0 };

  const hasPart = lines.some((l) => l.text.trim().toLowerCase().startsWith('*part'));

  // *ELSET, GENERATE 覆盖待删单元时无法安全改写，直接拒绝
  let curKwPre = '';
  let isGen = false;
  for (const l of lines) {
    const t = l.text.trim();
    if (t.startsWith('*') && !t.startsWith('**')) {
      curKwPre = t.substring(1).split(',')[0].trim().toUpperCase();
      isGen = curKwPre === 'ELSET' && t.toLowerCase().includes('generate');
      continue;
    }
    if (t === '' || t.startsWith('**')) continue;
    if (curKwPre === 'ELSET' && isGen) {
      const f = t.split(',');
      if (f.length >= 2) {
        const a = parseInt(f[0].trim(), 10);
        const b = parseInt(f[1].trim(), 10);
        let inc = f.length >= 3 ? parseInt(f[2].trim(), 10) : 1;
        if (!Number.isFinite(inc) || inc <= 0) inc = 1;
        if (Number.isFinite(a) && Number.isFinite(b)) {
          for (const lab of all) {
            if (lab >= a && lab <= b && (lab - a) % inc === 0) return { error: 'generate' };
          }
        }
      }
    }
  }

  const out = [];
  let curPart = '';
  let curKw = '';
  let deleted = 0;
  let skipCont = false;
  for (const entry of lines) {
    const t = entry.text.trim();
    if (t.startsWith('**')) {
      out.push(entry);
      skipCont = false;
      continue;
    }
    if (t.startsWith('*')) {
      const kw = t.substring(1).split(',')[0].trim().toUpperCase();
      const m = t.match(/^\*part\s*,\s*name\s*=\s*([^,]+)/i);
      if (m) curPart = m[1].trim();
      else if (kw === 'END PART') curPart = '';
      curKw = kw;
      skipCont = false;
      out.push(entry);
      continue;
    }
    if (t === '') {
      out.push(entry);
      continue;
    }
    let set = null;
    if (hasPart) {
      if (byPart.has(curPart)) set = byPart.get(curPart);
    } else {
      set = all;
    }
    // 被删单元的长连接续行（上一行以逗号结尾）
    if (curKw === 'ELEMENT' && skipCont) {
      skipCont = t.endsWith(',');
      continue;
    }
    if (set && curKw === 'ELEMENT') {
      const lab = parseInt(t.split(',')[0].trim(), 10);
      if (Number.isFinite(lab) && set.has(lab)) {
        deleted++;
        skipCont = t.endsWith(',');
        continue;
      }
      out.push(entry);
      continue;
    }
    if (set && curKw === 'ELSET') {
      const parts = entry.text.split(',');
      const kept = [];
      let removed = false;
      for (const p of parts) {
        const lab = parseInt(p.trim(), 10);
        if (Number.isFinite(lab) && set.has(lab)) {
          removed = true;
          continue;
        }
        kept.push(p);
      }
      if (removed) {
        const joined = kept.join(',');
        if (joined.trim() !== '') out.push({ text: joined, raw: null, eol: entry.eol });
        continue;
      }
    }
    out.push(entry);
  }
  if (deleted <= 0) return { removed: 0 };

  const bak = filePath + '.caeai-bak';
  if (!fs.existsSync(bak)) fs.copyFileSync(filePath, bak);
  writeEditableLines(filePath, { ...doc, entries: out });
  return { removed: deleted };
}

module.exports = { testInpMaterials, writeInpMaterials, removeInpElements, fmtNum };
