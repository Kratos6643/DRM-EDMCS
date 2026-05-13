export const state = {
  files: {
    drm: null,    // { id, originalName, size }
    edmcs: null,
    mapping: null,
    calc: null,
  },
  headers: {
    drm: [],
    edmcs: [],
  },
  rowCounts: { drm: null, edmcs: null },
  mappingMode: 'yes',
  keys: [{ drm: '', edmcs: '' }],
  pairs: [],          // [{drm, edmcs, rule, selected}]
  viewpointName: 'Entity_Viewpoint',
  job: null,
  result: null,
};

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit() { for (const l of listeners) l(state); }

const PROFILE_KEY = 'drm_edmcs_profiles_v1';
export function loadProfiles() {
  try { return JSON.parse(localStorage.getItem(PROFILE_KEY)) || []; }
  catch { return []; }
}
export function saveProfiles(list) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(list));
}
export function snapshotProfile(name) {
  return {
    name,
    savedAt: Date.now(),
    mappingMode: state.mappingMode,
    keys: state.keys,
    pairs: state.pairs.map((p) => ({ drm: p.drm, edmcs: p.edmcs, rule: p.rule, selected: p.selected })),
    viewpointName: state.viewpointName,
  };
}
export function applyProfile(p) {
  state.mappingMode = p.mappingMode || 'yes';
  state.keys = (p.keys && p.keys.length ? p.keys : [{ drm: '', edmcs: '' }]);
  state.viewpointName = p.viewpointName || 'Entity_Viewpoint';
  // Pairs reconciled later when mapping refresh runs
  state._pendingPairs = p.pairs || null;
}

const THEME_KEY = 'drm_edmcs_theme';
export function loadTheme() {
  return localStorage.getItem(THEME_KEY) || 'light';
}
export function saveTheme(t) {
  localStorage.setItem(THEME_KEY, t);
}
