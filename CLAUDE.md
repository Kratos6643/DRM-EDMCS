# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this project is

A DRM → EDMCS migration comparator. It diffs two CSV exports — one from Oracle DRM, one from Oracle EDMCS — and produces an **Action Script** (`.xlsx`) listing the `Update` / `Add` / `Delete` operations needed to bring EDMCS into alignment with DRM, plus supporting `Missing_Extra_*.csv` and `Detailed_Diffs_*.csv` reports.

Four independent implementations of the same engine live side by side; pick whichever fits the situation:

| Path | Backend | UI | Notes |
| --- | --- | --- | --- |
| `NodeJS_DuckDB/` | DuckDB via `duckdb` npm | Node web app (Express + static SPA) | Modern UI: drag-drop, preview, SSE progress, sortable/filterable tables, profile save. |
| `Python_DuckDB/` | DuckDB in-memory (`read_csv_auto` views) | Tkinter (`gui_app.py`) | Fast on large files; reads CSV directly into views. |
| `Python_Standard/` | SQLite on disk (`temp_comparison.db`) | Tkinter (`gui_app.py`) | No DuckDB dep; pandas chunks the CSV into the SQLite table. |
| `Comp_DRM_to_EDMCS*.html` | Pure browser JS (uses `xlsx.full.min.js` via CDN) | Single HTML page | All client-side; no server, no install. `_v4.html` is the latest. |

`Archive/` holds older HTML versions. `GE_SIT_ACCOUNT.zip` and `Account 2nd load.csv` are sample inputs, not code.

## Commands

Both Python variants use the same shape. From inside `Python_DuckDB/` or `Python_Standard/`:

```powershell
pip install -r requirements.txt

# GUI (preferred — drives everything via dialogs and a config builder):
python gui_app.py

# Headless run using the sibling config.json:
python compare_duckdb.py   # or: python compare_sqlite.py
```

For the Node web app, from inside `NodeJS_DuckDB/`:

```powershell
npm install
npm start           # serves http://localhost:5173
npm run dev         # same with --watch auto-restart on edits
```

`npm install` will fetch a prebuilt `duckdb` native binary for your platform — no separate DuckDB install. Uploads land in `NodeJS_DuckDB/uploads/`, generated outputs in `NodeJS_DuckDB/outputs/`.

There are no tests, lint config, or build steps in this repo.

## Architecture

### Node web app architecture

`NodeJS_DuckDB/` is structured as a thin server + a static SPA:

- **`server.js`** — Express bootstrap, mounts `/api/files` and `/api/compare` routers, serves `public/` as static.
- **`src/db.js`** — DuckDB connection wrapper, exposes `all` / `exec` as promises plus `q` (identifier quoter) and `lit` (string literal escaper).
- **`src/engine/normalize.js`** — `buildNormalizeExpr(colSql, rule)` returns a SQL expression that applies the rule's tokens **inline** (TRIM → `TRIM(...)`, NUMBER → `TRY_CAST(...)`, BOOLEAN_* → CASE, etc.). This sidesteps DuckDB Node's limited UDF support and is faster than per-row callbacks. A `normalizeJs` mirror exists for any non-SQL callers.
- **`src/engine/mapping.js`** — `getMappingPairs` (case-insensitive header lookup, same semantics as the Python version) and a small custom CSV parser used only for the small mapping/calc files; main CSVs go straight into DuckDB via `read_csv_auto`.
- **`src/engine/compare.js`** — the `run_comparison` port. Creates two DuckDB views over the CSVs, runs LEFT JOINs for missing/extra, then `UNION ALL`s one `WHERE normalize(d) IS DISTINCT FROM normalize(e)` query per pair into a single diff resultset. Builds `actionRows` in the same Update/Add/Delete order as the Python engine.
- **`src/engine/excel.js`** — writes the Action Script xlsx with `exceljs` and the Missing_Extra / Detailed_Diffs CSVs directly.
- **`src/jobStore.js`** — in-memory job registry. A job has a `log` array and a set of listeners; the SSE route pumps `appendLog` / `finishJob` events to subscribers.
- **`src/routes/files.js`** — `multer` disk storage, headers/preview endpoints. Each upload gets a UUID filename so two users (or tabs) don't collide.
- **`src/routes/compare.js`** — `POST /api/compare/run` kicks off `runJob` async (returns `jobId` immediately), `GET /api/compare/events/:jobId` streams SSE progress, `GET /result/:jobId` returns the final JSON with download filenames.

Frontend (`public/`):
- **`index.html`** — single page with five stepped cards (Files → Keys → Fields → Run → Results) and two modals (Preview, Profiles).
- **`js/main.js`** — the orchestration layer; dropzone handlers, key/field rendering, SSE subscription, results rendering.
- **`js/api.js`** — fetch wrappers, all server calls go through this.
- **`js/state.js`** — single shared `state` object + `localStorage` profile persistence + theme toggle.
- **`js/table.js`** — self-contained `DataTable` class with client-side sort/filter/paginate/CSV-export. Reused by preview modal and three results tabs.

### The engine API

Both `compare_duckdb.py` and `compare_sqlite.py` expose the same three callables — they are drop-in interchangeable at the function-call boundary:

- `run_comparison(config: dict, callback=None)` — main entry point. `callback` is a `log(msg)` sink so the GUI can stream progress into its Text widget.
- `get_mapping_pairs(mapping_file, drm_headers, edmcs_headers)` — parses a mapping CSV (`DRM Properties`, `EDMCS Properties`, optional `Rule` columns, case-insensitive) into `[{drm, edmcs, rule}, ...]`. Pairs whose columns are not present in **both** files' headers are silently dropped.
- `normalize_value(val, rule)` — registered as a SQL UDF named `NORMALIZE` so the diff query runs `WHERE NORMALIZE(d."X", '<rule>') != NORMALIZE(e."Y", '<rule>')` inside the database.

The HTML version re-implements all three in JS (search `normalizeValue`, `processMappings` in the HTML file) and operates on PapaParse-style row objects in memory.

### Config shape

Keys are passed as **two parallel lists** — `drm_keys` and `edmcs_keys` — because the DRM and EDMCS sides of a composite key may have different column names. Legacy `key_columns` (single list, same on both sides) is still accepted as a fallback. `run_comparison` raises if lengths don't match.

`selected_fields` (set by the GUI from the checkbox list) **bypasses** both `mapping_mode='yes'` (mapping-file auto-discovery) and `mapping_mode='no'` (header intersection). When writing changes that touch field discovery, remember there are three paths:

1. `selected_fields` present → use as-is.
2. `mapping_mode == 'yes'` → call `get_mapping_pairs`.
3. else → intersect DRM and EDMCS headers, excluding key columns.

`calc_props_file` is a two-column CSV (`Property, IsCalculated`). Properties flagged true are still emitted as columns in the Action Script but with **blank values** — calculated/derived fields shouldn't be pushed by the script.

### Normalization rules (the DSL inside the `Rule` column)

A rule is a string of tokens separated by `,` `;` `|` or `+`, applied left-to-right. Supported tokens (case-insensitive): `TRIM`, `UPPER`, `LOWER`, `TRIM_UPPER`, `TRIM_LOWER`, `BOOLEAN_UPPER` / `BOOLEAN_STANDARD` (maps yes/y/1/true → `TRUE` and no/n/0/false → `FALSE`), `NULL_EQ_EMPTY` (treats `null` / `n/a` / empty as `''`), `NUMBER` (strips commas and round-trips through `float`). The HTML, both Python engines, and the Node engine must stay in sync on this list — if you add a token, add it in **all four** places (Python `normalize_value`, Node `buildNormalizeExpr` + `normalizeJs`, JS `normalizeValue` in the HTML).

### Diff → Action Script translation

Inside `run_comparison`, after the SQL produces `missing_df`, `extra_df`, and `detail_df`:

- **Updates**: `detail_df` is grouped by composite key. For each group, every changed EDMCS column gets the DRM value; a DRM value that's empty becomes the literal string `<clear>` (EDMCS convention for "clear this field"). Untouched fields in the row are left blank.
- **Adds**: for each key in `missing_df` (in DRM but not EDMCS), the full DRM row is re-queried and every mapped field is copied over.
- **Deletes**: for each key in `extra_df` (in EDMCS but not DRM), all property columns are blank.

The header row of the Action Script always starts with `ActionCode, Name`, then `Parent` if there are ≥ 2 keys, then `Key_3..Key_N` for additional keys, then one column per mapped EDMCS property. The first key column is labeled `Name` and the second `Parent` regardless of the source column names — this matches the EDMCS import format and is **not** a bug.

### Outputs

Every run drops three timestamped files in the **current working directory** (not next to the script):

- `Missing_Extra_<ts>.csv`
- `Detailed_Diffs_<ts>.csv`
- `Action_Script_<viewpoint_name>_<ts>.xlsx` (only if there are actions)

The viewpoint name is also used as the sheet name (truncated to 31 chars — Excel's limit).
