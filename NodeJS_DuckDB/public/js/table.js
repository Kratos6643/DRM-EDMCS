export class DataTable {
  constructor(container, { columns, rows, pageSize = 50, emptyText = 'No data', onRowClick, allowHtml }) {
    this.container = container;
    this.columns = columns;
    this.rows = rows || [];
    this.pageSize = pageSize;
    this.emptyText = emptyText;
    this.onRowClick = onRowClick || null;
    this.allowHtml = new Set(allowHtml || []);
    this.search = '';
    this.sort = { col: null, dir: 1 };
    this.page = 0;
    this.render();
  }

  setRows(rows) { this.rows = rows || []; this.page = 0; this.render(); }

  filtered() {
    let out = this.rows;
    if (this.search) {
      const q = this.search.toLowerCase();
      out = out.filter((r) => this.columns.some((c) => {
        const v = this.allowHtml.has(c) ? (r._statusRaw ?? r[c]) : r[c];
        return String(v ?? '').toLowerCase().includes(q);
      }));
    }
    if (this.sort.col) {
      const c = this.sort.col;
      const d = this.sort.dir;
      const html = this.allowHtml.has(c);
      out = [...out].sort((a, b) => {
        const av = html ? (a._statusRaw ?? a[c]) : (a[c] ?? '');
        const bv = html ? (b._statusRaw ?? b[c]) : (b[c] ?? '');
        const an = Number(av), bn = Number(bv);
        if (!Number.isNaN(an) && !Number.isNaN(bn) && av !== '' && bv !== '') {
          return (an - bn) * d;
        }
        return String(av).localeCompare(String(bv)) * d;
      });
    }
    return out;
  }

  exportCsv() {
    const rows = this.filtered();
    const cell = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [
      this.columns.join(','),
      ...rows.map((r) => this.columns.map((c) => {
        const v = this.allowHtml.has(c) ? (r._statusRaw ?? r[c]) : r[c];
        return cell(v);
      }).join(',')),
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `export_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  render() {
    const rows = this.filtered();
    const totalPages = Math.max(1, Math.ceil(rows.length / this.pageSize));
    if (this.page >= totalPages) this.page = totalPages - 1;
    const start = this.page * this.pageSize;
    const slice = rows.slice(start, start + this.pageSize);

    this.container.innerHTML = '';
    const wrap = document.createElement('div');

    // Toolbar
    const tb = document.createElement('div');
    tb.className = 'dt-toolbar';
    tb.innerHTML = `
      <input type="search" placeholder="Filter rows…">
      <button class="btn-ghost dt-export">⬇ Export CSV</button>
    `;
    tb.querySelector('input').value = this.search;
    tb.querySelector('input').addEventListener('input', (e) => {
      this.search = e.target.value;
      this.page = 0;
      this.render();
    });
    tb.querySelector('.dt-export').addEventListener('click', () => this.exportCsv());
    wrap.appendChild(tb);

    // Scroll area
    const scroll = document.createElement('div');
    scroll.className = 'dt-scroll';
    if (!rows.length) {
      scroll.innerHTML = `<div style="padding:40px;text-align:center;color:var(--text-muted);">${this.emptyText}</div>`;
    } else {
      const table = document.createElement('table');
      table.className = 'dt';
      const thead = document.createElement('thead');
      const trh = document.createElement('tr');
      for (const c of this.columns) {
        const th = document.createElement('th');
        const arrow = this.sort.col === c ? (this.sort.dir > 0 ? '▲' : '▼') : '';
        th.innerHTML = `${escapeHtml(c)} <span class="arrow">${arrow}</span>`;
        th.addEventListener('click', () => {
          if (this.sort.col === c) this.sort.dir *= -1;
          else { this.sort.col = c; this.sort.dir = 1; }
          this.render();
        });
        trh.appendChild(th);
      }
      thead.appendChild(trh);
      table.appendChild(thead);

      const tbody = document.createElement('tbody');
      for (const r of slice) {
        const tr = document.createElement('tr');
        if (this.onRowClick) {
          tr.classList.add('clickable');
          tr.addEventListener('click', () => this.onRowClick(r));
        }
        for (const c of this.columns) {
          const td = document.createElement('td');
          const val = r[c];
          if (this.allowHtml.has(c)) {
            td.innerHTML = val == null ? '' : String(val);
          } else {
            td.textContent = val == null ? '' : String(val);
            td.title = td.textContent;
          }
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      scroll.appendChild(table);
    }
    wrap.appendChild(scroll);

    // Footer
    const foot = document.createElement('div');
    foot.className = 'dt-foot';
    foot.innerHTML = `
      <span>Showing <strong>${rows.length ? start + 1 : 0}–${Math.min(start + this.pageSize, rows.length)}</strong> of <strong>${rows.length.toLocaleString()}</strong> rows</span>
      <span style="flex:1"></span>
      <div class="dt-pagination">
        <button class="btn-ghost" data-act="first" ${this.page === 0 ? 'disabled' : ''}>«</button>
        <button class="btn-ghost" data-act="prev" ${this.page === 0 ? 'disabled' : ''}>‹</button>
        <span>Page <strong>${this.page + 1}</strong> / ${totalPages}</span>
        <button class="btn-ghost" data-act="next" ${this.page >= totalPages - 1 ? 'disabled' : ''}>›</button>
        <button class="btn-ghost" data-act="last" ${this.page >= totalPages - 1 ? 'disabled' : ''}>»</button>
      </div>
    `;
    foot.querySelectorAll('button').forEach((b) => {
      b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'first') this.page = 0;
        else if (act === 'prev') this.page = Math.max(0, this.page - 1);
        else if (act === 'next') this.page = Math.min(totalPages - 1, this.page + 1);
        else if (act === 'last') this.page = totalPages - 1;
        this.render();
      });
    });
    wrap.appendChild(foot);

    this.container.appendChild(wrap);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}
