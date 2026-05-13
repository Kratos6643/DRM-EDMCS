export const state = {
  files: {
    drm: null,    // { id, originalName, size, delimiter, delimiterLabel }
    edmcs: null,
    mapping: null,
    calc: null,
  },
  delimOverrides: { drm: null, edmcs: null },
  headers: {
    drm: [],
    edmcs: [],
  },
  rowCounts: { drm: null, edmcs: null },
  mappingMode: 'yes',
  keys: [{ drm: '', edmcs: '', rule: '' }],
  pairs: [],            // [{drm, edmcs, rule, selected, mode}]
  customPairs: [],      // user-added manual mappings; survive mode changes
  recommendedIds: new Set(),
  viewpointName: 'Entity_Viewpoint',
  job: null,
  result: null,
  filters: { mainStatus: 'ALL' },
};

const listeners = new Set();
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
export function emit() { for (const l of listeners) l(state); }

const THEME_KEY = 'drm_edmcs_theme';
export function loadTheme() {
  return localStorage.getItem(THEME_KEY) || 'light';
}
export function saveTheme(t) {
  localStorage.setItem(THEME_KEY, t);
}

const AUDIT_PATTERNS = [
  'created', 'creation', 'created date', 'updated date', 'modified',
  'timestamp', 'audit', 'load date', 'last changed', 'last export',
  'sysdate', 'today', 'batchid', 'last month',
];

export function isAuditField(label) {
  const l = (label || '').toLowerCase();
  return AUDIT_PATTERNS.some((p) => l.includes(p));
}

export function pairId(p) {
  return `${p.drm}::${p.edmcs}`;
}
