import sqlite3
import pandas as pd
import json
import os
from datetime import datetime

# ==========================================
# 1. Configuration & Normalization Engine
# ==========================================

def load_config():
    with open('config.json', 'r') as f:
        return json.load(f)

def normalize_value(val, rule):
    if val is None or pd.isna(val):
        res = ""
    else:
        res = str(val)
        
    if not rule or pd.isna(rule):
        return res
        
    tokens = [t.strip().upper() for t in str(rule).replace('+', ',').replace(';', ',').replace('|', ',').split(',')]
    
    for t in tokens:
        if t == 'TRIM': res = res.strip()
        elif t == 'UPPER': res = res.upper()
        elif t == 'LOWER': res = res.lower()
        elif t == 'TRIM_UPPER': res = res.strip().upper()
        elif t == 'TRIM_LOWER': res = res.strip().lower()
        elif t in ['BOOLEAN_UPPER', 'BOOLEAN_STANDARD']:
            l = res.strip().lower()
            if l in ['true', 'yes', 'y', '1']: res = 'TRUE'
            elif l in ['false', 'no', 'n', '0']: res = 'FALSE'
        elif t == 'NULL_EQ_EMPTY':
            tr = res.strip().lower()
            if tr in ['', 'null', 'n/a']: res = ''
        elif t == 'NUMBER':
            cand = res.strip().replace(',', '')
            try:
                if cand != '': res = str(float(cand))
            except ValueError:
                pass
    return res

# ==========================================
# 2. Database & Data Loading
# ==========================================

def load_csv_to_sqlite(db_conn, file_path, table_name, encoding='utf-8', chunksize=100000):
    print(f"Loading {file_path} into SQLite table '{table_name}'...")
    # Use pandas to read in chunks and append to sqlite
    for i, chunk in enumerate(pd.read_csv(file_path, encoding=encoding, chunksize=chunksize, dtype=str)):
        chunk.to_sql(table_name, db_conn, if_exists='replace' if i == 0 else 'append', index=False)
    print(f"Done loading {table_name}.")

def get_mapping_pairs(mapping_file, drm_headers, edmcs_headers):
    map_df = pd.read_csv(mapping_file, dtype=str)
    
    # Auto-detect headers (case insensitive)
    dh = next((c for c in map_df.columns if c.lower() == 'drm properties'), None)
    eh = next((c for c in map_df.columns if c.lower() == 'edmcs properties'), None)
    rh = next((c for c in map_df.columns if c.lower() == 'rule'), None)
    
    if not dh or not eh:
        raise ValueError("Mapping file must have 'DRM Properties' and 'EDMCS Properties' columns.")
        
    pairs = []
    for _, row in map_df.iterrows():
        d_prop = str(row[dh]).strip() if pd.notna(row[dh]) else ''
        e_prop = str(row[eh]).strip() if pd.notna(row[eh]) else ''
        rule = str(row[rh]).strip() if rh and pd.notna(row[rh]) else ''
        
        if d_prop and e_prop and d_prop in drm_headers and e_prop in edmcs_headers:
            pairs.append({'drm': d_prop, 'edmcs': e_prop, 'rule': rule})
            
    return pairs

# ==========================================
# 3. Core Logic
# ==========================================

def run_comparison(config, callback=None):
    def log(msg):
        if callback:
            callback(msg)
        else:
            print(msg)

    log("Starting DRM x EDMCS SQLite Comparator...")
    encoding = config.get('encoding', 'utf-8')
    d_keys = config.get('drm_keys', config.get('key_columns', []))
    e_keys = config.get('edmcs_keys', config.get('key_columns', []))
    
    if not d_keys or not e_keys or len(d_keys) != len(e_keys):
        raise ValueError("You must specify a matching number of DRM and EDMCS key columns.")
        
    # Setup temporary SQLite database on disk
    db_file = 'temp_comparison.db'
    if os.path.exists(db_file):
        os.remove(db_file)
        
    conn = sqlite3.connect(db_file)
    conn.create_function("NORMALIZE", 2, normalize_value)
    
    # Load Data
    log("Loading files into SQLite database... This may take a minute for gigabyte files.")
    load_csv_to_sqlite(conn, config['drm_file'], 'drm', encoding)
    load_csv_to_sqlite(conn, config['edmcs_file'], 'edmcs', encoding)
    
    # Extract Headers
    cursor = conn.cursor()
    cursor.execute("PRAGMA table_info(drm)")
    drm_headers = [row[1] for row in cursor.fetchall()]
    cursor.execute("PRAGMA table_info(edmcs)")
    edmcs_headers = [row[1] for row in cursor.fetchall()]
    
    # Determine Comparison Fields
    if 'selected_fields' in config and config['selected_fields']:
        pairs = config['selected_fields']
    else:
        pairs = []
        if config.get('mapping_mode', '').lower() == 'yes' and config.get('mapping_file'):
            pairs = get_mapping_pairs(config['mapping_file'], drm_headers, edmcs_headers)
        else:
            for h in drm_headers:
                if h in edmcs_headers and h not in d_keys and h not in e_keys:
                    pairs.append({'drm': h, 'edmcs': h, 'rule': ''})
                    
        pairs = [p for p in pairs if p['drm'] not in d_keys and p['edmcs'] not in e_keys]
        
    log(f"Comparing {len(pairs)} fields based on {len(d_keys)} key columns.")
    
    # ==========================================
    # 4. SQL Comparison Engine
    # ==========================================
    
    log("Running SQL comparison engine...")
    
    # Join Conditions
    join_cond = " AND ".join([f"d.\"{dk}\" = e.\"{ek}\"" for dk, ek in zip(d_keys, e_keys)])
    key_selects_d = ", ".join([f"d.\"{dk}\" AS \"Key_{i+1}\"" for i, dk in enumerate(d_keys)])
    key_selects_e = ", ".join([f"e.\"{ek}\" AS \"Key_{i+1}\"" for i, ek in enumerate(e_keys)])
    
    # 4a. Find Missing in EDMCS
    missing_sql = f"""
    SELECT {key_selects_d}, 'DRM' as Source, 'MISSING_IN_EDMCS' as Status
    FROM drm d
    LEFT JOIN edmcs e ON {join_cond}
    WHERE e."{e_keys[0]}" IS NULL
    """
    missing_df = pd.read_sql(missing_sql, conn)
    
    # 4b. Find Extra in EDMCS
    extra_sql = f"""
    SELECT {key_selects_e}, 'EDMCS' as Source, 'EXTRA_IN_EDMCS' as Status
    FROM edmcs e
    LEFT JOIN drm d ON {join_cond}
    WHERE d."{d_keys[0]}" IS NULL
    """
    extra_df = pd.read_sql(extra_sql, conn)
    
    missing_extra_df = pd.concat([missing_df, extra_df], ignore_index=True)
    
    # 4c. Find Value Mismatches (Detailed Diffs)
    diff_queries = []
    for p in pairs:
        dp = p['drm']
        ep = p['edmcs']
        rule = p['rule']
        # SQLite Query using our Custom UDF
        q = f"""
        SELECT {key_selects_d}, '{dp} -> {ep}' AS Field, 
               d."{dp}" AS DRM_Val, e."{ep}" AS EDMCS_Val,
               'VALUE_MISMATCH' AS Type
        FROM drm d
        JOIN edmcs e ON {join_cond}
        WHERE NORMALIZE(d."{dp}", '{rule}') != NORMALIZE(e."{ep}", '{rule}')
        """
        diff_queries.append(q)
        
    diff_sql = " UNION ALL ".join(diff_queries)
    if diff_sql:
        detail_df = pd.read_sql(diff_sql, conn)
    else:
        detail_df = pd.DataFrame()
        
    # ==========================================
    # 5. Export Action Script
    # ==========================================
    log("Generating Action Script...")
    action_headers = ['ActionCode', 'Name']
    if len(d_keys) > 1: action_headers.append('Parent')
    for i in range(2, len(d_keys)): action_headers.append(f'Key_{i+1}')
    
    action_headers.extend([p['edmcs'] for p in pairs])
    
    # Load calculated props if provided
    calc_props = []
    if config.get('calc_props_file') and os.path.exists(config['calc_props_file']):
        cp_df = pd.read_csv(config['calc_props_file'])
        # Assuming format: Property, IsCalculated
        for _, r in cp_df.iterrows():
            if str(r.iloc[1]).strip().lower() in ['true', 'yes', '1']:
                calc_props.append(str(r.iloc[0]).strip())
                
    action_rows = []
    
    # 5a. Updates
    if not detail_df.empty:
        # Group diffs by keys
        key_cols = [f"Key_{i+1}" for i in range(len(d_keys))]
        grouped = detail_df.groupby(key_cols)
        
        for name, group in grouped:
            # name is a tuple of key values
            key_vals = [name] if isinstance(name, str) else list(name)
            
            row = ['Update'] + key_vals
            
            # Initialize with blanks
            field_updates = {p['edmcs']: '' for p in pairs}
            
            for _, diff_row in group.iterrows():
                # Field format is "drm -> edmcs"
                ep = diff_row['Field'].split(' -> ')[1]
                drm_v = str(diff_row['DRM_Val']) if pd.notna(diff_row['DRM_Val']) else ''
                field_updates[ep] = '<clear>' if drm_v == '' else drm_v
                
            for p in pairs:
                ep = p['edmcs']
                dp = p['drm']
                if ep in calc_props or dp in calc_props:
                    row.append('')
                else:
                    row.append(field_updates[ep])
                    
            action_rows.append(row)
            
    # 5b. Adds (Missing in EDMCS)
    if not missing_df.empty:
        # We need the full DRM records for these keys to construct the Add statement
        miss_keys = missing_df[key_cols].values.tolist()
        
        for k_vals in miss_keys:
            # Query the full DRM row
            k_cond = " AND ".join([f'"{k}" = ?' for k in d_keys])
            q = f'SELECT * FROM drm WHERE {k_cond}'
            cursor.execute(q, k_vals)
            d_row = cursor.fetchone()
            
            if d_row:
                row_dict = dict(zip(drm_headers, d_row))
                row = ['Add'] + k_vals
                for p in pairs:
                    dp = p['drm']
                    ep = p['edmcs']
                    if ep in calc_props or dp in calc_props:
                        row.append('')
                    else:
                        row.append(str(row_dict.get(dp, '')))
                action_rows.append(row)
                
    # 5c. Deletes (Extra in EDMCS)
    if not extra_df.empty:
        ext_keys = extra_df[key_cols].values.tolist()
        for k_vals in ext_keys:
            row = ['Delete'] + k_vals
            # Deletes usually don't need properties mapped
            row.extend([''] * len(pairs))
            action_rows.append(row)

    # ==========================================
    # 6. Save Outputs
    # ==========================================
    log("Exporting Results...")
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    
    missing_extra_df.to_csv(f'Missing_Extra_{timestamp}.csv', index=False)
    detail_df.to_csv(f'Detailed_Diffs_{timestamp}.csv', index=False)
    log("Exported CSVs successfully.")
    
    if action_rows:
        action_df = pd.DataFrame(action_rows, columns=action_headers)
        action_file = f'Action_Script_{config.get("viewpoint_name", "Viewpoint")}_{timestamp}.xlsx'
        action_df.to_excel(action_file, index=False, sheet_name=config.get('viewpoint_name', 'Viewpoint')[:31])
        log(f"Exported Action Script: {action_file} with {len(action_rows)} actions.")
    else:
        log("No actions required. Action script not generated.")
        
    # Cleanup
    conn.close()
    if os.path.exists(db_file):
        try:
            os.remove(db_file)
        except:
            pass
    log("Process complete!")

if __name__ == "__main__":
    run_comparison(load_config())
