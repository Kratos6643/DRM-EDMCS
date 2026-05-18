import * as api from './api.js';
import { state, subscribe, emit, loadTheme, saveTheme, isAuditField, pairId } from './state.js';
import { DataTable } from './table.js';

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => Array.from(root.querySelectorAll(s));

// ============================================================
// Theme
// ============================================================
document.documentElement.setAttribute('data-theme', loadTheme());
$('#themeBtn').addEventListener('click', () => {
  const cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', cur);
  saveTheme(cur);
});

// ============================================================
// Toast
// ============================================================
let toastTimer;
function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

// ============================================================
// Dropzones
// ============================================================
function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function delimLabel(d) {
  if (d === '\t') return 'tab';
  if (d === ',') return 'comma';
  if (d === ';') return 'semicolon';
  if (d === '|') return 'pipe';
  return d;
}

function effectiveDelim(target) {
  if (!state.files[target]) return null;
  return state.delimOverrides[target] || state.files[target].delimiter || ',';
}

function refreshDropzone(target) {
  const dz = $(`.dropzone[data-target="${target}"]`);
  const fileInfo = $(`[data-file-info="${target}"]`);
  const fileMeta = $(`[data-file-meta="${target}"]`);
  const previewBtn = $(`[data-preview="${target}"]`);
  const clearBtn = $(`[data-clear="${target}"]`);
  const f = state.files[target];
  dz.classList.toggle('has-file', !!f);
  if (f) {
    fileInfo.textContent = `${f.originalName} (${bytes(f.size)})`;
    fileInfo.classList.add('has');
    previewBtn.disabled = false;
    clearBtn.disabled = false;
    if (fileMeta && (target === 'drm' || target === 'edmcs' || target === 'mapping' || target === 'calc')) {
      let html = '';
      // Sheet picker for Excel files with multiple sheets
      if (f.isExcel && Array.isArray(f.sheets) && f.sheets.length > 1) {
        html += `
          <span class="lbl">Sheet:</span>
          <select data-sheet-pick="${target}">
            ${f.sheets.map((s) => `<option value="${escapeAttr(s.id)}" ${s.id === f.id ? 'selected' : ''}>${escapeHtml(s.name)} (${s.rowCount.toLocaleString()} rows · ${s.colCount} cols)</option>`).join('')}
          </select>
        `;
      } else if (f.isExcel) {
        html += `<span class="badge">xlsx sheet: ${escapeHtml(f.activeSheet || f.sheets?.[0]?.name || 'Sheet1')}</span>`;
      }
      if (target === 'drm' || target === 'edmcs') {
        html += `
          <span class="lbl">Delimiter:</span>
          <span class="badge">detected: ${delimLabel(f.delimiter || ',')}</span>
          <select data-delim-override="${target}">
            <option value="">use detected</option>
            <option value=",">comma ,</option>
            <option value="\t">tab \\t</option>
            <option value=";">semicolon ;</option>
            <option value="|">pipe |</option>
          </select>
        `;
      }
      fileMeta.innerHTML = html;

      const dsel = fileMeta.querySelector('[data-delim-override]');
      if (dsel) {
        dsel.value = state.delimOverrides[target] || '';
        dsel.addEventListener('change', async (e) => {
          state.delimOverrides[target] = e.target.value || null;
          await loadHeaders(target);
          await refreshFieldsFromMappingOrDirect();
          emit();
        });
      }
      const ssel = fileMeta.querySelector('[data-sheet-pick]');
      if (ssel) {
        ssel.addEventListener('change', async (e) => {
          const newSheetId = e.target.value;
          const sheet = f.sheets.find((s) => s.id === newSheetId);
          if (!sheet) return;
          f.id = newSheetId;
          f.activeSheet = sheet.name;
          state.delimOverrides[target] = null;
          await loadHeaders(target);
          await refreshFieldsFromMappingOrDirect();
          refreshDropzone(target);
          emit();
          toast(`Switched to sheet "${sheet.name}"`, 'success');
        });
      }
    } else if (fileMeta) {
      fileMeta.innerHTML = '';
    }
  } else {
    fileInfo.textContent = '';
    fileInfo.classList.remove('has');
    if (fileMeta) fileMeta.innerHTML = '';
    previewBtn.disabled = true;
    clearBtn.disabled = true;
  }
}

async function handleFile(target, file) {
  if (!file) return;
  const fileInfo = $(`[data-file-info="${target}"]`);
  fileInfo.textContent = `Uploading ${file.name}…`;
  fileInfo.classList.remove('has');
  try {
    const up = await api.uploadFile(file);
    state.files[target] = up;
    refreshDropzone(target);
    if (target === 'drm' || target === 'edmcs') {
      await loadHeaders(target);
      await refreshFieldsFromMappingOrDirect();
    } else if (target === 'mapping') {
      await refreshFieldsFromMappingOrDirect();
    }
    emit();
    toast(`${target.toUpperCase()} loaded`, 'success');
  } catch (err) {
    fileInfo.textContent = '';
    toast(err.message, 'error');
  }
}

$$('.dropzone').forEach((dz) => {
  const target = dz.dataset.target;
  const input = dz.querySelector('input[type="file"]');
  dz.addEventListener('click', (e) => {
    if (e.target.tagName === 'BUTTON') return;
    input.click();
  });
  input.addEventListener('change', () => handleFile(target, input.files[0]));
  dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('drag'); });
  dz.addEventListener('dragleave', () => dz.classList.remove('drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('drag');
    handleFile(target, e.dataTransfer.files[0]);
  });
});

$$('[data-clear]').forEach((b) => {
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    const t = b.dataset.clear;
    if (state.files[t]) {
      try { await api.clearFile(state.files[t].id); } catch {}
      state.files[t] = null;
      if (t === 'drm' || t === 'edmcs') {
        state.headers[t] = [];
        state.rowCounts[t] = null;
        state.delimOverrides[t] = null;
        state.customPairs = [];
      }
      refreshDropzone(t);
      await refreshFieldsFromMappingOrDirect();
      emit();
    }
  });
});

$$('[data-preview]').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    openPreview(b.dataset.preview);
  });
});

// ============================================================
// Mapping mode
// ============================================================
$$('input[name="mapping_mode"]').forEach((r) => {
  r.addEventListener('change', async () => {
    state.mappingMode = r.value;
    await refreshFieldsFromMappingOrDirect();
    emit();
  });
});

// ============================================================
// Headers + Keys
// ============================================================
async function loadHeaders(target) {
  if (!state.files[target]) { state.headers[target] = []; return; }
  try {
    const delim = effectiveDelim(target);
    const { headers } = await api.getHeaders(state.files[target].id, delim);
    state.headers[target] = headers;
    const { total } = await api.previewFile(state.files[target].id, 1, delim);
    state.rowCounts[target] = total;
  } catch (err) {
    toast(`Failed to read headers: ${err.message}`, 'error');
  }
  renderKeys();
  refreshSidebar();
}

function renderKeys() {
  const root = $('#keyRows');
  root.innerHTML = '';
  state.keys.forEach((k, i) => {
    const row = document.createElement('div');
    row.className = 'key-row';
    row.innerHTML = `
      <span class="key-label">Key ${i + 1}</span>
      <select data-side="drm" data-idx="${i}"></select>
      <span class="arrow">⇄</span>
      <select data-side="edmcs" data-idx="${i}"></select>
      <input type="text" class="key-rule" data-side="rule" data-idx="${i}"
             placeholder="Rule (e.g. PREFIX_STRIP:VE_)" value="${escapeAttr(k.rule || '')}">
    `;
    const fillSelect = (sel, opts, current) => {
      sel.innerHTML = '<option value="">— select column —</option>' +
        opts.map((o) => `<option value="${escapeAttr(o)}" ${o === current ? 'selected' : ''}>${escapeHtml(o)}</option>`).join('');
    };
    fillSelect(row.querySelector('[data-side="drm"]'), state.headers.drm, k.drm);
    fillSelect(row.querySelector('[data-side="edmcs"]'), state.headers.edmcs, k.edmcs);
    row.addEventListener('change', async (e) => {
      const idx = Number(e.target.dataset.idx);
      const side = e.target.dataset.side;
      if (side === 'rule') return; // handled below to avoid full refresh per keystroke
      state.keys[idx][side] = e.target.value;
      await refreshFieldsFromMappingOrDirect();
      emit();
    });
    row.querySelector('.key-rule').addEventListener('input', (e) => {
      state.keys[Number(e.target.dataset.idx)].rule = e.target.value;
    });
    root.appendChild(row);
  });
}

$('#addKeyBtn').addEventListener('click', () => {
  if (state.keys.length >= 10) return;
  state.keys.push({ drm: '', edmcs: '', rule: '' });
  renderKeys();
  emit();
});
$('#removeKeyBtn').addEventListener('click', async () => {
  if (state.keys.length <= 1) return;
  state.keys.pop();
  renderKeys();
  await refreshFieldsFromMappingOrDirect();
  emit();
});

// ============================================================
// Fields (Comparison pairs)
// ============================================================
async function refreshFieldsFromMappingOrDirect() {
  if (!state.files.drm || !state.files.edmcs) {
    state.pairs = [];
    state.recommendedIds = new Set();
    refreshAddMappingForm();
    renderFields();
    refreshSidebar();
    return;
  }
  const dKeys = state.keys.map((k) => k.drm).filter(Boolean);
  const eKeys = state.keys.map((k) => k.edmcs).filter(Boolean);

  let basePairs = [];
  if (state.mappingMode === 'yes' && state.files.mapping) {
    try {
      const { pairs } = await api.fetchMappingPairs({
        mapping_id: state.files.mapping.id,
        drm_id: state.files.drm.id,
        edmcs_id: state.files.edmcs.id,
        drm_delim: effectiveDelim('drm'),
        edmcs_delim: effectiveDelim('edmcs'),
      });
      basePairs = pairs.map((p) => ({
        ...p,
        mode: 'mapped',
        selected: !isAuditField(`${p.drm} ${p.edmcs} ${p.rule || ''}`),
      }));
    } catch (err) {
      basePairs = [];
      toast(err.message, 'error');
    }
  } else if (state.mappingMode === 'no') {
    const eSet = new Set(state.headers.edmcs);
    basePairs = state.headers.drm
      .filter((h) => eSet.has(h))
      .map((h) => ({ drm: h, edmcs: h, rule: '', mode: 'direct', selected: !isAuditField(h) }));
  }

  // Merge custom pairs: custom OVERRIDES auto when (drm, edmcs) collides.
  const customByKey = new Map(state.customPairs.map((p) => [pairId(p), p]));
  const seenCustom = new Set();
  const merged = basePairs.map((p) => {
    const k = pairId(p);
    if (customByKey.has(k)) {
      seenCustom.add(k);
      const c = customByKey.get(k);
      return { ...c, mode: 'custom', selected: c.selected !== false };
    }
    return p;
  });
  for (const c of state.customPairs) {
    const k = pairId(c);
    if (!seenCustom.has(k)) {
      merged.push({ ...c, mode: 'custom', selected: c.selected !== false });
    }
  }

  state.pairs = merged.filter((p) => !dKeys.includes(p.drm) && !eKeys.includes(p.edmcs));

  state.recommendedIds = new Set(
    state.pairs.filter((p) => !isAuditField(`${p.drm} ${p.edmcs} ${p.rule || ''}`)).map(pairId)
  );

  refreshAddMappingForm();
  renderFields();
  refreshSidebar();
}

function refreshAddMappingForm() {
  const dl1 = $('#amfDrmList');
  const dl2 = $('#amfEdmcsList');
  dl1.innerHTML = state.headers.drm.map((h) => `<option value="${escapeAttr(h)}">`).join('');
  dl2.innerHTML = state.headers.edmcs.map((h) => `<option value="${escapeAttr(h)}">`).join('');
}

function renderFields() {
  const root = $('#fieldList');
  const search = $('#fieldSearch').value.trim().toLowerCase();
  root.innerHTML = '';
  const visible = state.pairs.filter((p) => {
    if (!search) return true;
    return (
      p.drm.toLowerCase().includes(search) ||
      p.edmcs.toLowerCase().includes(search) ||
      (p.rule || '').toLowerCase().includes(search)
    );
  });
  if (!state.pairs.length) {
    root.innerHTML = `<div class="muted" style="padding:24px;text-align:center;">No fields available. Load DRM & EDMCS files${state.mappingMode === 'yes' ? ' and a mapping file' : ''}.</div>`;
  } else if (!visible.length) {
    root.innerHTML = `<div class="muted" style="padding:24px;text-align:center;">No fields match the filter.</div>`;
  } else {
    for (const p of visible) {
      const row = document.createElement('div');
      row.className = 'field-row';
      const ruleBadge = p.rule ? `<span class="rule">${escapeHtml(p.rule)}</span>` : '';
      const isAudit = isAuditField(`${p.drm} ${p.edmcs}`);
      const isCustom = p.mode === 'custom';
      row.innerHTML = `
        <label>
          <input type="checkbox" ${p.selected ? 'checked' : ''}>
          <div class="names">
            <span class="name">${escapeHtml(p.drm)}</span>
            <span class="arrow">→</span>
            <span class="name">${escapeHtml(p.edmcs)}</span>
            ${isCustom ? '<span class="pill custom">custom</span>' : (p.drm === p.edmcs ? '' : '<span class="pill">remapped</span>')}
            ${isAudit ? '<span class="pill" style="background:var(--warning-bg);color:var(--warning-text);">audit</span>' : ''}
          </div>
        </label>
        <div style="display:flex;align-items:center;gap:8px;">
          ${ruleBadge}
          ${isCustom ? `<button class="row-remove" title="Remove this manual mapping" data-remove-drm="${escapeAttr(p.drm)}" data-remove-edmcs="${escapeAttr(p.edmcs)}">×</button>` : ''}
        </div>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        p.selected = e.target.checked;
        if (isCustom) {
          const cp = state.customPairs.find((c) => c.drm === p.drm && c.edmcs === p.edmcs);
          if (cp) cp.selected = e.target.checked;
        }
        updateFieldCount();
      });
      const removeBtn = row.querySelector('.row-remove');
      if (removeBtn) {
        removeBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          const d = removeBtn.dataset.removeDrm;
          const ed = removeBtn.dataset.removeEdmcs;
          state.customPairs = state.customPairs.filter((c) => !(c.drm === d && c.edmcs === ed));
          await refreshFieldsFromMappingOrDirect();
          toast('Removed manual mapping', 'success');
        });
      }
      root.appendChild(row);
    }
  }
  updateFieldCount();
}

function updateFieldCount() {
  const sel = state.pairs.filter((p) => p.selected).length;
  $('#fieldCount').textContent = `${sel} / ${state.pairs.length} selected`;
}

$('#fieldSearch').addEventListener('input', renderFields);
$('#fieldSelectAll').addEventListener('click', () => { state.pairs.forEach((p) => (p.selected = true)); renderFields(); });
$('#fieldClearAll').addEventListener('click', () => { state.pairs.forEach((p) => (p.selected = false)); renderFields(); });
$('#fieldRecommended').addEventListener('click', () => {
  state.pairs.forEach((p) => { p.selected = state.recommendedIds.has(pairId(p)); });
  renderFields();
  toast(`Selected ${state.recommendedIds.size} recommended fields (excluded audit/timestamp columns)`, 'success');
});

// === Manual mapping form ===
$('#addMappingBtn').addEventListener('click', () => {
  if (!state.headers.drm.length || !state.headers.edmcs.length) {
    return toast('Load DRM and EDMCS files first', 'error');
  }
  const f = $('#addMappingForm');
  f.hidden = !f.hidden;
  if (!f.hidden) {
    refreshAddMappingForm();
    $('#amfDrm').focus();
  }
});
$('#amfCancel').addEventListener('click', () => {
  $('#addMappingForm').hidden = true;
  $('#amfDrm').value = '';
  $('#amfEdmcs').value = '';
  $('#amfRule').value = '';
});
$('#amfAdd').addEventListener('click', async () => {
  const drm = $('#amfDrm').value.trim();
  const edmcs = $('#amfEdmcs').value.trim();
  const rule = $('#amfRule').value.trim();
  if (!drm || !edmcs) return toast('Pick both DRM and EDMCS columns', 'error');
  if (!state.headers.drm.includes(drm)) return toast(`DRM column "${drm}" not found`, 'error');
  if (!state.headers.edmcs.includes(edmcs)) return toast(`EDMCS column "${edmcs}" not found`, 'error');
  if (state.customPairs.some((c) => c.drm === drm && c.edmcs === edmcs)) {
    return toast('That pair already exists', 'error');
  }
  state.customPairs.push({ drm, edmcs, rule, mode: 'custom', selected: true });
  $('#amfDrm').value = '';
  $('#amfEdmcs').value = '';
  $('#amfRule').value = '';
  await refreshFieldsFromMappingOrDirect();
  toast(`Added ${drm} → ${edmcs}`, 'success');
  $('#amfDrm').focus();
});
$$('#amfDrm, #amfEdmcs, #amfRule').forEach((el) => {
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); $('#amfAdd').click(); }
    if (e.key === 'Escape') $('#amfCancel').click();
  });
});

// ============================================================
// Sidebar stats
// ============================================================
function refreshSidebar() {
  $('#sb-drm').textContent = state.rowCounts.drm == null ? '—' : state.rowCounts.drm.toLocaleString();
  $('#sb-edmcs').textContent = state.rowCounts.edmcs == null ? '—' : state.rowCounts.edmcs.toLocaleString();
  $('#sb-fields').textContent = state.pairs.length ? `${state.pairs.filter((p) => p.selected).length} / ${state.pairs.length}` : '—';
}

// ============================================================
// Active step (scrollspy)
// ============================================================
const stepIds = ['files', 'keys', 'fields', 'run', 'results'];
const stepObserver = new IntersectionObserver((entries) => {
  for (const ent of entries) {
    if (ent.isIntersecting) {
      const id = ent.target.id.replace('step-', '');
      $$('.step').forEach((s) => s.classList.toggle('active', s.dataset.step === id));
    }
  }
}, { rootMargin: '-30% 0% -60% 0%' });
stepIds.forEach((id) => {
  const el = document.getElementById(`step-${id}`);
  if (el) stepObserver.observe(el);
});

// ============================================================
// Validate Setup
// ============================================================
function gatherKeys() {
  return {
    dKeys: state.keys.map((k) => k.drm),
    eKeys: state.keys.map((k) => k.edmcs),
  };
}

$('#validateBtn').addEventListener('click', async () => {
  const box = $('#validateResult');
  const { dKeys, eKeys } = gatherKeys();
  if (!state.files.drm || !state.files.edmcs) {
    box.hidden = false; box.className = 'validate-box bad';
    box.textContent = 'Upload DRM and EDMCS files first.';
    return;
  }
  if (dKeys.some((k) => !k) || eKeys.some((k) => !k)) {
    box.hidden = false; box.className = 'validate-box bad';
    box.textContent = 'Fill in every key column on both sides (DRM + EDMCS).';
    return;
  }
  box.hidden = false; box.className = 'validate-box';
  box.textContent = 'Checking for duplicate keys…';

  try {
    const r = await api.validateSetup({
      drm_id: state.files.drm.id,
      edmcs_id: state.files.edmcs.id,
      drm_keys: dKeys,
      edmcs_keys: eKeys,
      key_rules: state.keys.map((k) => k.rule || ''),
      drm_delim: effectiveDelim('drm'),
      edmcs_delim: effectiveDelim('edmcs'),
    });
    if (r.ok) {
      box.className = 'validate-box ok';
      box.innerHTML = `✓ Setup looks good. Key columns are unique on both sides. ${state.pairs.filter((p) => p.selected).length} field(s) selected.`;
    } else {
      box.className = 'validate-box bad';
      const drmDup = r.drm.count
        ? `<strong>DRM:</strong> ${r.drm.count} duplicate key group(s). Examples:\n${r.drm.samples.map((s) => '  ' + JSON.stringify(s)).join('\n')}`
        : '';
      const eDup = r.edmcs.count
        ? `<strong>EDMCS:</strong> ${r.edmcs.count} duplicate key group(s). Examples:\n${r.edmcs.samples.map((s) => '  ' + JSON.stringify(s)).join('\n')}`
        : '';
      box.innerHTML = `✗ Duplicate keys found — comparison would produce wrong results.<pre>${drmDup}${drmDup && eDup ? '\n\n' : ''}${eDup}</pre>`;
    }
  } catch (err) {
    box.className = 'validate-box bad';
    box.textContent = `Validation failed: ${err.message}`;
  }
});

// ============================================================
// Run
// ============================================================
$('#viewpointName').addEventListener('input', (e) => { state.viewpointName = e.target.value; });

$('#runBtn').addEventListener('click', async () => {
  const { dKeys, eKeys } = gatherKeys();
  const dk = dKeys.filter(Boolean);
  const ek = eKeys.filter(Boolean);
  if (!state.files.drm || !state.files.edmcs) return toast('Upload DRM and EDMCS files first', 'error');
  if (!dk.length || dk.length !== ek.length) return toast('Select matching key columns on both sides', 'error');
  if (state.mappingMode === 'yes' && !state.files.mapping) return toast('Mapping mode is "yes" but no mapping file is loaded', 'error');

  $('#step-results').hidden = true;
  $('#validateResult').hidden = true;
  $('#progressBox').hidden = false;
  $('#progressLog').textContent = '';
  $('#progressTitle').textContent = 'Running…';
  const dot = $('.progress-h .dot');
  dot.className = 'dot pulse';
  $('#runBtn').disabled = true;
  $('#validateBtn').disabled = true;

  const t0 = Date.now();
  const elapsedTimer = setInterval(() => {
    $('#progressElapsed').textContent = `${((Date.now() - t0) / 1000).toFixed(1)}s`;
  }, 100);

  try {
    const config = {
      drm_id: state.files.drm.id,
      edmcs_id: state.files.edmcs.id,
      mapping_id: state.files.mapping?.id || '',
      calc_id: state.files.calc?.id || '',
      drm_keys: dk,
      edmcs_keys: ek,
      mapping_mode: state.mappingMode,
      viewpoint_name: state.viewpointName,
      selected_fields: state.pairs.filter((p) => p.selected).map((p) => ({ drm: p.drm, edmcs: p.edmcs, rule: p.rule || '' })),
      key_rules: state.keys.map((k) => k.rule || ''),
      drm_delim: effectiveDelim('drm'),
      edmcs_delim: effectiveDelim('edmcs'),
    };
    const { jobId } = await api.startRun(config);
    state.job = jobId;

    await new Promise((resolve, reject) => {
      const close = api.subscribeEvents(jobId, (evt) => {
        if (evt.type === 'log') {
          $('#progressLog').textContent += evt.msg + '\n';
          $('#progressLog').scrollTop = $('#progressLog').scrollHeight;
        } else if (evt.type === 'done') {
          close();
          resolve();
        } else if (evt.type === 'error') {
          close();
          reject(new Error(evt.message));
        }
      });
    });

    const result = await api.getResult(jobId);
    state.result = result;
    renderResults();
    dot.className = 'dot done';
    $('#progressTitle').textContent = 'Done';
    toast('Comparison complete', 'success');
  } catch (err) {
    dot.className = 'dot error';
    $('#progressTitle').textContent = 'Failed';
    toast(err.message, 'error');
  } finally {
    clearInterval(elapsedTimer);
    $('#runBtn').disabled = false;
    $('#validateBtn').disabled = false;
  }
});

// ============================================================
// Results
// ============================================================
let mainTbl, detailTbl, missingTbl, extraTbl;

function renderResults() {
  const r = state.result;
  $('#step-results').hidden = false;
  $('#step-results').scrollIntoView({ behavior: 'smooth', block: 'start' });

  const s = r.stats;
  const divergencePct = s.divergencePct.toFixed(2);

  // KPIs
  $('#kpiRow').innerHTML = `
    <div class="kpi"><div class="label">DRM rows</div><div class="value">${s.drmCount.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">EDMCS rows</div><div class="value">${s.edmcsCount.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">Matched (exact)</div><div class="value" style="color:var(--success)">${s.matchedRecords.toLocaleString()}</div></div>
    <div class="kpi update"><div class="label">Mismatch records</div><div class="value">${s.mismatchRecords.toLocaleString()}</div></div>
    <div class="kpi add"><div class="label">Missing (Adds)</div><div class="value">${s.missing.toLocaleString()}</div></div>
    <div class="kpi delete"><div class="label">Extra (Deletes)</div><div class="value">${s.extra.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">Divergence %</div><div class="value">${divergencePct}%</div></div>
    <div class="kpi"><div class="label">Duration</div><div class="value">${(s.durationMs / 1000).toFixed(2)}s</div></div>
  `;

  // Downloads
  const dl = $('#downloads');
  dl.innerHTML = '';
  const links = r.downloads || {};
  if (links.action) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn" href="${api.downloadUrl(links.action)}">📊 Action Script (.xlsx)</a>`);
  if (links.main) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn csv" href="${api.downloadUrl(links.main)}">⬇ Main Results (.csv)</a>`);
  if (links.detail) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn csv" href="${api.downloadUrl(links.detail)}">⬇ Detailed Diffs (.csv)</a>`);
  if (links.missingExtra) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn csv" href="${api.downloadUrl(links.missingExtra)}">⬇ Missing/Extra (.csv)</a>`);
  if (!dl.children.length) dl.innerHTML = `<div class="muted">No actions detected — files already aligned.</div>`;

  // Summary
  $('#summaryView').innerHTML = `
    <div class="summary-row"><span class="k">DRM rows</span><span class="v">${s.drmCount.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">EDMCS rows</span><span class="v">${s.edmcsCount.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Matched records (no diffs)</span><span class="v" style="color:var(--success)">${s.matchedRecords.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Records with value diffs</span><span class="v" style="color:var(--warning)">${s.mismatchRecords.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Missing in EDMCS (DRM only)</span><span class="v" style="color:var(--success)">${s.missing.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Extra in EDMCS (EDMCS only)</span><span class="v" style="color:var(--danger)">${s.extra.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Total mismatched cells</span><span class="v" style="color:var(--warning)">${s.mismatchCells.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Divergence %</span><span class="v">${divergencePct}%</span></div>
    <div class="summary-row"><span class="k">Action rows (Update+Add+Delete)</span><span class="v">${(s.updates + s.adds + s.deletes).toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Compared fields</span><span class="v">${r.pairs.length}</span></div>
    <div class="summary-row"><span class="k">Key columns</span><span class="v">${r.keyCount}</span></div>
    <div class="summary-row"><span class="k">Engine time</span><span class="v">${(s.durationMs / 1000).toFixed(2)}s</span></div>
  `;

  // Tables
  const keyCols = Array.from({ length: r.keyCount }, (_, i) => `Key_${i + 1}`);

  // Decorate Main rows: convert Status to colored pill
  const mainDecorated = r.main.map((row) => ({
    ...row,
    _statusRaw: row.Status,
    Status: `<span class="st-pill st-${row.Status}">${row.Status}</span>`,
  }));

  mainTbl = new DataTable($('#mainTable'), {
    columns: [...keyCols, 'Status', 'DiffCount', 'Diffs'],
    rows: mainDecorated,
    emptyText: 'No results.',
    allowHtml: ['Status'],
    onRowClick: (row) => openDrilldown(keyCols.map((c) => row[c])),
  });

  detailTbl = new DataTable($('#detailTable'), {
    columns: [...keyCols, 'Field', 'DRM_Val', 'EDMCS_Val', 'Rule'],
    rows: r.detail,
    emptyText: 'No value mismatches.',
    onRowClick: (row) => openDrilldown(keyCols.map((c) => row[c])),
  });
  missingTbl = new DataTable($('#missingTable'), {
    columns: keyCols,
    rows: r.missing,
    emptyText: 'No rows missing in EDMCS.',
    onRowClick: (row) => openDrilldown(keyCols.map((c) => row[c])),
  });
  extraTbl = new DataTable($('#extraTable'), {
    columns: keyCols,
    rows: r.extra,
    emptyText: 'No extra rows in EDMCS.',
    onRowClick: (row) => openDrilldown(keyCols.map((c) => row[c])),
  });
}

// Main status filter
$('#mainStatusFilter').addEventListener('change', (e) => {
  if (!mainTbl || !state.result) return;
  const v = e.target.value;
  const keyCols = Array.from({ length: state.result.keyCount }, (_, i) => `Key_${i + 1}`);
  const all = state.result.main.map((row) => ({
    ...row,
    _statusRaw: row.Status,
    Status: `<span class="st-pill st-${row.Status}">${row.Status}</span>`,
  }));
  const rows = v === 'ALL' ? all : all.filter((r) => r._statusRaw === v);
  mainTbl.setRows(rows);
});

// Tabs
$$('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
    const name = t.dataset.tab;
    $$('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  });
});

// ============================================================
// Drilldown modal
// ============================================================
async function openDrilldown(keyVals) {
  if (!state.job) return;
  const cleaned = keyVals.map((v) => (v == null ? '' : String(v)));
  $('#drilldownTitle').textContent = `Record · ${cleaned.join(' | ')}`;
  $('#drilldownMeta').textContent = 'Loading…';
  $('#drilldownContent').innerHTML = '';
  $('#drilldownModal').hidden = false;

  try {
    const data = await api.fetchDrilldown(state.job, cleaned);
    const drmRow = data.drm;
    const edmcsRow = data.edmcs;
    const pairs = state.result.pairs;

    if (!drmRow && !edmcsRow) {
      $('#drilldownMeta').textContent = 'Record not found in either source.';
      return;
    }

    const status = !drmRow ? 'EXTRA_IN_EDMCS' : !edmcsRow ? 'MISSING_IN_EDMCS' : 'matched';
    let metaParts = [];
    if (drmRow) metaParts.push('Found in DRM');
    if (edmcsRow) metaParts.push('Found in EDMCS');
    metaParts.push(`<span class="st-pill st-${status}">${status === 'matched' ? 'MATCHED' : status}</span>`);
    $('#drilldownMeta').innerHTML = metaParts.join(' · ');

    let html = `
      <div class="dd-toolbar">
        <input type="search" id="ddSearch" placeholder="Filter fields…">
        <label style="display:inline-flex;gap:6px;align-items:center;font-size:13px;color:var(--text-muted);">
          <input type="checkbox" id="ddDiffOnly"> Show diffs only
        </label>
      </div>
      <table id="ddTable">
        <thead><tr><th style="width:30%">Field</th><th style="width:35%">DRM Value</th><th style="width:35%">EDMCS Value</th></tr></thead>
        <tbody>
    `;

    const rows = pairs.map((p) => {
      const dV = drmRow ? (drmRow[p.drm] ?? '') : null;
      const eV = edmcsRow ? (edmcsRow[p.edmcs] ?? '') : null;
      const dNorm = drmRow ? normalizeJs(dV, p.rule) : null;
      const eNorm = edmcsRow ? normalizeJs(eV, p.rule) : null;
      const isDiff = drmRow && edmcsRow && dNorm !== eNorm;
      return { p, dV, eV, isDiff, missing: !drmRow || !edmcsRow };
    });

    for (const { p, dV, eV, isDiff, missing } of rows) {
      const cls = isDiff ? 'diff' : (missing ? '' : 'match');
      const dDisplay = drmRow == null ? `<span class="empty">— record missing in DRM —</span>` : (dV === '' ? `<span class="empty">∅</span>` : escapeHtml(dV));
      const eDisplay = edmcsRow == null ? `<span class="empty">— record missing in EDMCS —</span>` : (eV === '' ? `<span class="empty">∅</span>` : escapeHtml(eV));
      const ruleSub = p.rule ? `<span class="sub">Rule: ${escapeHtml(p.rule)}</span>` : '';
      const mapSub = p.drm !== p.edmcs ? `<span class="sub">${escapeHtml(p.drm)} → ${escapeHtml(p.edmcs)}</span>` : `<span class="sub">${escapeHtml(p.drm)}</span>`;
      html += `<tr class="${cls}" data-diff="${isDiff ? 1 : 0}" data-text="${escapeAttr((p.drm + ' ' + p.edmcs + ' ' + p.rule).toLowerCase())}">
        <td class="field-cell">${p.drm === p.edmcs ? escapeHtml(p.drm) : escapeHtml(p.edmcs)}${mapSub}${ruleSub}</td>
        <td class="val-cell">${dDisplay}</td>
        <td class="val-cell">${eDisplay}</td>
      </tr>`;
    }

    html += '</tbody></table>';
    $('#drilldownContent').innerHTML = html;

    const diffCount = rows.filter((r) => r.isDiff).length;
    $('#drilldownMeta').innerHTML += ` · <strong>${diffCount}</strong> field(s) differ`;

    const ddSearch = $('#ddSearch');
    const ddDiffOnly = $('#ddDiffOnly');
    const applyFilter = () => {
      const q = ddSearch.value.trim().toLowerCase();
      const diffOnly = ddDiffOnly.checked;
      $$('#ddTable tbody tr').forEach((tr) => {
        const matchesSearch = !q || tr.dataset.text.includes(q);
        const matchesDiff = !diffOnly || tr.dataset.diff === '1';
        tr.style.display = (matchesSearch && matchesDiff) ? '' : 'none';
      });
    };
    ddSearch.addEventListener('input', applyFilter);
    ddDiffOnly.addEventListener('change', applyFilter);

  } catch (err) {
    $('#drilldownMeta').textContent = `Error: ${err.message}`;
  }
}

$('#drilldownClose').addEventListener('click', () => { $('#drilldownModal').hidden = true; });
$('#drilldownModal').addEventListener('click', (e) => { if (e.target.id === 'drilldownModal') $('#drilldownModal').hidden = true; });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    $('#drilldownModal').hidden = true;
    $('#previewModal').hidden = true;
  }
});

// ============================================================
// Preview modal
// ============================================================
async function openPreview(target) {
  if (!state.files[target]) return;
  $('#previewTitle').textContent = `Preview · ${target.toUpperCase()}`;
  $('#previewMeta').textContent = 'Loading…';
  $('#previewTable').innerHTML = '';
  $('#previewModal').hidden = false;
  try {
    const { headers, rows, total } = await api.previewFile(state.files[target].id, 200, effectiveDelim(target));
    $('#previewMeta').textContent = `Showing first ${rows.length} of ${total.toLocaleString()} rows · ${headers.length} columns · delim=${delimLabel(effectiveDelim(target) || ',')}`;
    new DataTable($('#previewTable'), { columns: headers, rows, pageSize: 25 });
  } catch (err) {
    $('#previewMeta').textContent = `Error: ${err.message}`;
  }
}
$('#previewClose').addEventListener('click', () => { $('#previewModal').hidden = true; });
$('#previewModal').addEventListener('click', (e) => { if (e.target.id === 'previewModal') $('#previewModal').hidden = true; });

// ============================================================
// Helpers
// ============================================================
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

function normalizeJs(val, rule) {
  let res = val == null ? '' : String(val);
  if (!rule) return res;
  const tokens = String(rule).replace(/[+;|]/g, ',').split(',').map((t) => t.trim().toUpperCase()).filter(Boolean);
  for (const t of tokens) {
    if (t === 'TRIM') res = res.trim();
    else if (t === 'UPPER') res = res.toUpperCase();
    else if (t === 'LOWER') res = res.toLowerCase();
    else if (t === 'TRIM_UPPER') res = res.trim().toUpperCase();
    else if (t === 'TRIM_LOWER') res = res.trim().toLowerCase();
    else if (t === 'BOOLEAN_UPPER' || t === 'BOOLEAN_STANDARD') {
      const l = res.trim().toLowerCase();
      if (['true', 'yes', 'y', '1'].includes(l)) res = 'TRUE';
      else if (['false', 'no', 'n', '0'].includes(l)) res = 'FALSE';
    } else if (t === 'NULL_EQ_EMPTY') {
      const l = res.trim().toLowerCase();
      if (['', 'null', 'n/a'].includes(l)) res = '';
    } else if (t === 'NUMBER') {
      const cand = res.trim().replace(/,/g, '');
      if (cand !== '' && !Number.isNaN(Number(cand))) res = String(Number(cand));
    }
  }
  return res;
}

// ============================================================
// Init
// ============================================================
renderKeys();
renderFields();
refreshSidebar();
subscribe(refreshSidebar);
