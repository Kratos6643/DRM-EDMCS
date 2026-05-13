import * as api from './api.js';
import { state, subscribe, emit, loadProfiles, saveProfiles, snapshotProfile, applyProfile, loadTheme, saveTheme } from './state.js';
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
  toastTimer = setTimeout(() => { el.hidden = true; }, 3000);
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

function refreshDropzone(target) {
  const dz = $(`.dropzone[data-target="${target}"]`);
  const fileInfo = $(`[data-file-info="${target}"]`);
  const previewBtn = $(`[data-preview="${target}"]`);
  const clearBtn = $(`[data-clear="${target}"]`);
  const f = state.files[target];
  dz.classList.toggle('has-file', !!f);
  if (f) {
    fileInfo.textContent = `${f.originalName} (${bytes(f.size)})`;
    fileInfo.classList.add('has');
    previewBtn.disabled = false;
    clearBtn.disabled = false;
  } else {
    fileInfo.textContent = '';
    fileInfo.classList.remove('has');
    previewBtn.disabled = true;
    clearBtn.disabled = true;
  }
}

async function handleFile(target, file) {
  if (!file) return;
  const dz = $(`.dropzone[data-target="${target}"]`);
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
    dz.classList.remove('has-file');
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
    const { headers } = await api.getHeaders(state.files[target].id);
    state.headers[target] = headers;
    const { total } = await api.previewFile(state.files[target].id, 1);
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
      state.keys[idx][side] = e.target.value;
      await refreshFieldsFromMappingOrDirect();
      emit();
    });
    root.appendChild(row);
  });
}

$('#addKeyBtn').addEventListener('click', () => {
  if (state.keys.length >= 10) return;
  state.keys.push({ drm: '', edmcs: '' });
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
    renderFields();
    refreshSidebar();
    return;
  }
  const dKeys = state.keys.map((k) => k.drm).filter(Boolean);
  const eKeys = state.keys.map((k) => k.edmcs).filter(Boolean);

  if (state.mappingMode === 'yes' && state.files.mapping) {
    try {
      const { pairs } = await api.fetchMappingPairs({
        mapping_id: state.files.mapping.id,
        drm_id: state.files.drm.id,
        edmcs_id: state.files.edmcs.id,
      });
      state.pairs = pairs
        .filter((p) => !dKeys.includes(p.drm) && !eKeys.includes(p.edmcs))
        .map((p) => ({ ...p, selected: true }));
    } catch (err) {
      state.pairs = [];
      toast(err.message, 'error');
    }
  } else if (state.mappingMode === 'no') {
    const eSet = new Set(state.headers.edmcs);
    state.pairs = state.headers.drm
      .filter((h) => eSet.has(h) && !dKeys.includes(h) && !eKeys.includes(h))
      .map((h) => ({ drm: h, edmcs: h, rule: '', selected: true }));
  } else {
    state.pairs = [];
  }

  if (state._pendingPairs) {
    const lookup = new Map(state._pendingPairs.map((p) => [`${p.drm}::${p.edmcs}`, p]));
    for (const p of state.pairs) {
      const saved = lookup.get(`${p.drm}::${p.edmcs}`);
      if (saved) p.selected = saved.selected;
    }
    state._pendingPairs = null;
  }

  renderFields();
  refreshSidebar();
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
      row.innerHTML = `
        <label>
          <input type="checkbox" ${p.selected ? 'checked' : ''}>
          <div class="names">
            <span class="name">${escapeHtml(p.drm)}</span>
            <span class="arrow">→</span>
            <span class="name">${escapeHtml(p.edmcs)}</span>
            ${p.drm === p.edmcs ? '' : '<span class="pill">remapped</span>'}
          </div>
        </label>
        <div>${ruleBadge}</div>
      `;
      row.querySelector('input').addEventListener('change', (e) => {
        p.selected = e.target.checked;
        updateFieldCount();
      });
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
// Run
// ============================================================
$('#viewpointName').addEventListener('input', (e) => { state.viewpointName = e.target.value; });

$('#runBtn').addEventListener('click', async () => {
  const dKeys = state.keys.map((k) => k.drm).filter(Boolean);
  const eKeys = state.keys.map((k) => k.edmcs).filter(Boolean);
  if (!state.files.drm || !state.files.edmcs) return toast('Upload DRM and EDMCS files first', 'error');
  if (!dKeys.length || dKeys.length !== eKeys.length) return toast('Select matching key columns on both sides', 'error');
  if (state.mappingMode === 'yes' && !state.files.mapping) return toast('Mapping mode is "yes" but no mapping file is loaded', 'error');

  $('#step-results').hidden = true;
  $('#progressBox').hidden = false;
  $('#progressLog').textContent = '';
  $('#progressTitle').textContent = 'Running…';
  const dot = $('.progress-h .dot');
  dot.className = 'dot pulse';
  $('#runBtn').disabled = true;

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
      drm_keys: dKeys,
      edmcs_keys: eKeys,
      mapping_mode: state.mappingMode,
      viewpoint_name: state.viewpointName,
      selected_fields: state.pairs.filter((p) => p.selected).map((p) => ({ drm: p.drm, edmcs: p.edmcs, rule: p.rule || '' })),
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
  }
});

// ============================================================
// Results
// ============================================================
let detailTbl, missingTbl, extraTbl;

function renderResults() {
  const r = state.result;
  $('#step-results').hidden = false;
  $('#step-results').scrollIntoView({ behavior: 'smooth', block: 'start' });

  // KPIs
  const k = $('#kpiRow');
  const s = r.stats;
  k.innerHTML = `
    <div class="kpi"><div class="label">DRM rows</div><div class="value">${s.drmCount.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">EDMCS rows</div><div class="value">${s.edmcsCount.toLocaleString()}</div></div>
    <div class="kpi update"><div class="label">Updates</div><div class="value">${s.updates.toLocaleString()}</div></div>
    <div class="kpi add"><div class="label">Adds</div><div class="value">${s.adds.toLocaleString()}</div></div>
    <div class="kpi delete"><div class="label">Deletes</div><div class="value">${s.deletes.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">Mismatched cells</div><div class="value">${s.mismatchCells.toLocaleString()}</div></div>
    <div class="kpi"><div class="label">Duration</div><div class="value">${(s.durationMs / 1000).toFixed(2)}s</div></div>
  `;

  // Downloads
  const dl = $('#downloads');
  dl.innerHTML = '';
  const links = r.downloads || {};
  if (links.action) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn" href="${api.downloadUrl(links.action)}">📊 Action Script (.xlsx)</a>`);
  if (links.detail) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn csv" href="${api.downloadUrl(links.detail)}">⬇ Detailed Diffs (.csv)</a>`);
  if (links.missingExtra) dl.insertAdjacentHTML('beforeend', `<a class="dl-btn csv" href="${api.downloadUrl(links.missingExtra)}">⬇ Missing/Extra (.csv)</a>`);
  if (!dl.children.length) dl.innerHTML = `<div class="muted">No actions detected — files already aligned.</div>`;

  // Summary
  $('#summaryView').innerHTML = `
    <div class="summary-row"><span class="k">DRM rows</span><span class="v">${s.drmCount.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">EDMCS rows</span><span class="v">${s.edmcsCount.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Missing in EDMCS</span><span class="v" style="color:var(--success)">${s.missing.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Extra in EDMCS</span><span class="v" style="color:var(--danger)">${s.extra.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Mismatched cells</span><span class="v" style="color:var(--warning)">${s.mismatchCells.toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Action rows (Update+Add+Delete)</span><span class="v">${(s.updates + s.adds + s.deletes).toLocaleString()}</span></div>
    <div class="summary-row"><span class="k">Compared fields</span><span class="v">${r.pairs.length}</span></div>
    <div class="summary-row"><span class="k">Key columns</span><span class="v">${r.keyCount}</span></div>
    <div class="summary-row"><span class="k">Engine time</span><span class="v">${(s.durationMs / 1000).toFixed(2)}s</span></div>
  `;

  // Tables
  const keyCols = Array.from({ length: r.keyCount }, (_, i) => `Key_${i + 1}`);
  detailTbl = new DataTable($('#detailTable'), {
    columns: [...keyCols, 'Field', 'DRM_Val', 'EDMCS_Val', 'Rule'],
    rows: r.detail,
    emptyText: 'No value mismatches.',
  });
  missingTbl = new DataTable($('#missingTable'), {
    columns: keyCols,
    rows: r.missing,
    emptyText: 'No rows missing in EDMCS.',
  });
  extraTbl = new DataTable($('#extraTable'), {
    columns: keyCols,
    rows: r.extra,
    emptyText: 'No extra rows in EDMCS.',
  });
}

// Tabs
$$('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
    const name = t.dataset.tab;
    $$('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  });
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
    const { headers, rows, total } = await api.previewFile(state.files[target].id, 200);
    $('#previewMeta').textContent = `Showing first ${rows.length} of ${total.toLocaleString()} rows · ${headers.length} columns`;
    new DataTable($('#previewTable'), { columns: headers, rows, pageSize: 25 });
  } catch (err) {
    $('#previewMeta').textContent = `Error: ${err.message}`;
  }
}
$('#previewClose').addEventListener('click', () => { $('#previewModal').hidden = true; });
$('#previewModal').addEventListener('click', (e) => { if (e.target.id === 'previewModal') $('#previewModal').hidden = true; });

// ============================================================
// Profiles
// ============================================================
function renderProfileList() {
  const list = $('#profileList');
  const profiles = loadProfiles();
  list.innerHTML = profiles.length
    ? profiles.map((p, i) => `
      <li>
        <div>
          <div class="pname">${escapeHtml(p.name)}</div>
          <div class="pmeta">${new Date(p.savedAt).toLocaleString()} · ${p.keys.length} key(s) · ${p.pairs.length} field(s)</div>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn-ghost" data-load="${i}">Load</button>
          <button class="btn-ghost danger" data-del="${i}">Delete</button>
        </div>
      </li>
    `).join('')
    : '<li class="muted">No saved profiles yet.</li>';

  list.querySelectorAll('[data-load]').forEach((b) => b.addEventListener('click', async () => {
    const p = loadProfiles()[Number(b.dataset.load)];
    applyProfile(p);
    $('#viewpointName').value = state.viewpointName;
    $$('input[name="mapping_mode"]').forEach((r) => (r.checked = r.value === state.mappingMode));
    renderKeys();
    await refreshFieldsFromMappingOrDirect();
    $('#profileModal').hidden = true;
    toast(`Loaded profile "${p.name}"`, 'success');
  }));
  list.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const arr = loadProfiles();
    arr.splice(Number(b.dataset.del), 1);
    saveProfiles(arr);
    renderProfileList();
  }));
}
$('#profileBtn').addEventListener('click', () => { renderProfileList(); $('#profileModal').hidden = false; });
$('#profileClose').addEventListener('click', () => { $('#profileModal').hidden = true; });
$('#profileModal').addEventListener('click', (e) => { if (e.target.id === 'profileModal') $('#profileModal').hidden = true; });
$('#profileSave').addEventListener('click', () => {
  const name = $('#profileName').value.trim();
  if (!name) return toast('Enter a profile name', 'error');
  const arr = loadProfiles();
  arr.push(snapshotProfile(name));
  saveProfiles(arr);
  $('#profileName').value = '';
  renderProfileList();
  toast(`Saved "${name}"`, 'success');
});

// ============================================================
// Helpers
// ============================================================
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

// ============================================================
// Init
// ============================================================
renderKeys();
renderFields();
refreshSidebar();
subscribe(refreshSidebar);
