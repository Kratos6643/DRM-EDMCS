import tkinter as tk
from tkinter import ttk, filedialog, messagebox
import threading
import pandas as pd
import json
import os

from compare_sqlite import run_comparison, get_mapping_pairs

class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("DRM x EDMCS SQLite Comparator")
        self.geometry("900x750")
        self.configure(padx=10, pady=10)
        
        self.drm_headers = []
        self.edmcs_headers = []
        self.available_pairs = []
        self.key_dropdowns = []
        
        self.create_widgets()
        
    def create_widgets(self):
        # -- 1. Configuration --
        f1 = ttk.LabelFrame(self, text="1. Files & Config")
        f1.pack(fill="x", pady=5)
        
        self.drm_file_var = tk.StringVar()
        self.edmcs_file_var = tk.StringVar()
        self.mapping_file_var = tk.StringVar()
        self.calc_file_var = tk.StringVar()
        
        ttk.Label(f1, text="DRM File:").grid(row=0, column=0, sticky="e", padx=5, pady=2)
        ttk.Entry(f1, textvariable=self.drm_file_var, width=60).grid(row=0, column=1, padx=5, pady=2)
        ttk.Button(f1, text="Browse...", command=lambda: self.browse_file(self.drm_file_var)).grid(row=0, column=2, padx=5, pady=2)
        
        ttk.Label(f1, text="EDMCS File:").grid(row=1, column=0, sticky="e", padx=5, pady=2)
        ttk.Entry(f1, textvariable=self.edmcs_file_var, width=60).grid(row=1, column=1, padx=5, pady=2)
        ttk.Button(f1, text="Browse...", command=lambda: self.browse_file(self.edmcs_file_var)).grid(row=1, column=2, padx=5, pady=2)
        
        self.mapping_mode_var = tk.StringVar(value="yes")
        ttk.Label(f1, text="Mapping Mode:").grid(row=2, column=0, sticky="e", padx=5, pady=2)
        mode_frame = ttk.Frame(f1)
        mode_frame.grid(row=2, column=1, sticky="w", padx=5, pady=2)
        ttk.Radiobutton(mode_frame, text="Yes (Use Mapping File)", variable=self.mapping_mode_var, value="yes").pack(side="left")
        ttk.Radiobutton(mode_frame, text="No (Direct Match)", variable=self.mapping_mode_var, value="no").pack(side="left", padx=10)
        
        ttk.Label(f1, text="Mapping File:").grid(row=3, column=0, sticky="e", padx=5, pady=2)
        ttk.Entry(f1, textvariable=self.mapping_file_var, width=60).grid(row=3, column=1, padx=5, pady=2)
        ttk.Button(f1, text="Browse...", command=lambda: self.browse_file(self.mapping_file_var)).grid(row=3, column=2, padx=5, pady=2)
        
        ttk.Label(f1, text="Encoding:").grid(row=4, column=0, sticky="e", padx=5, pady=2)
        self.encoding_cb = ttk.Combobox(f1, values=["utf-8", "windows-1252", "iso-8859-1"], state="readonly")
        self.encoding_cb.current(0)
        self.encoding_cb.grid(row=4, column=1, sticky="w", padx=5, pady=2)
        
        ttk.Button(f1, text="Load Headers", command=self.load_headers).grid(row=4, column=2, padx=5, pady=5)
        
        # -- 2. Key Selection --
        self.f2 = ttk.LabelFrame(self, text="2. Unique Key Columns")
        self.f2.pack(fill="x", pady=5)
        
        btn_frame = ttk.Frame(self.f2)
        btn_frame.pack(anchor="w", padx=5, pady=5)
        ttk.Button(btn_frame, text="Add Key Column", command=self.add_key_row).pack(side="left", padx=5)
        ttk.Button(btn_frame, text="Remove Last Key", command=self.remove_key_row).pack(side="left", padx=5)
        
        self.keys_frame = ttk.Frame(self.f2)
        self.keys_frame.pack(fill="x", padx=5, pady=5)
        self.add_key_row() # Add default 1 key
        
        # -- 3. Comparison Fields --
        f3 = ttk.LabelFrame(self, text="3. Comparison Fields")
        f3.pack(fill="both", expand=True, pady=5)
        
        btn_frame3 = ttk.Frame(f3)
        btn_frame3.pack(anchor="w", padx=5, pady=2)
        ttk.Button(btn_frame3, text="Select All", command=lambda: self.set_all_fields(True)).pack(side="left", padx=5)
        ttk.Button(btn_frame3, text="Clear All", command=lambda: self.set_all_fields(False)).pack(side="left", padx=5)
        
        # Scrollable frame for checkboxes
        canvas = tk.Canvas(f3)
        scrollbar = ttk.Scrollbar(f3, orient="vertical", command=canvas.yview)
        self.scrollable_frame = ttk.Frame(canvas)
        
        self.scrollable_frame.bind(
            "<Configure>",
            lambda e: canvas.configure(scrollregion=canvas.bbox("all"))
        )
        
        canvas.create_window((0, 0), window=self.scrollable_frame, anchor="nw")
        canvas.configure(yscrollcommand=scrollbar.set)
        
        canvas.pack(side="left", fill="both", expand=True)
        scrollbar.pack(side="right", fill="y")
        
        self.field_vars = []
        
        # -- 4. Action Script & Execute --
        f4 = ttk.LabelFrame(self, text="4. Execution")
        f4.pack(fill="x", pady=5)
        
        ttk.Label(f4, text="Viewpoint Name:").grid(row=0, column=0, sticky="e", padx=5, pady=2)
        self.vp_var = tk.StringVar(value="Entity_Viewpoint")
        ttk.Entry(f4, textvariable=self.vp_var, width=30).grid(row=0, column=1, sticky="w", padx=5, pady=2)
        
        ttk.Label(f4, text="Calc Props (Opt):").grid(row=1, column=0, sticky="e", padx=5, pady=2)
        ttk.Entry(f4, textvariable=self.calc_file_var, width=40).grid(row=1, column=1, sticky="w", padx=5, pady=2)
        ttk.Button(f4, text="Browse...", command=lambda: self.browse_file(self.calc_file_var)).grid(row=1, column=2, padx=5, pady=2)
        
        self.run_btn = ttk.Button(f4, text="Run Comparison", command=self.run_comparison_thread)
        self.run_btn.grid(row=2, column=0, columnspan=3, pady=10)
        
        # -- Log --
        self.log_text = tk.Text(self, height=8, state='disabled')
        self.log_text.pack(fill="x", pady=5)
        
    def browse_file(self, string_var):
        path = filedialog.askopenfilename(filetypes=[("CSV/TXT files", "*.csv *.txt"), ("All files", "*.*")])
        if path:
            string_var.set(path)
            
    def log(self, msg):
        self.log_text.config(state='normal')
        self.log_text.insert(tk.END, msg + "\n")
        self.log_text.see(tk.END)
        self.log_text.config(state='disabled')
        self.update_idletasks()

    def add_key_row(self):
        if len(self.key_dropdowns) >= 10: return
        idx = len(self.key_dropdowns)
        
        row_frame = ttk.Frame(self.keys_frame)
        row_frame.pack(fill="x", pady=2)
        
        ttk.Label(row_frame, text=f"Key {idx+1} (DRM):", width=15).pack(side="left")
        d_cb = ttk.Combobox(row_frame, values=self.drm_headers, state="readonly", width=25)
        d_cb.pack(side="left", padx=5)
        
        ttk.Label(row_frame, text=" (EDMCS):").pack(side="left")
        e_cb = ttk.Combobox(row_frame, values=self.edmcs_headers, state="readonly", width=25)
        e_cb.pack(side="left", padx=5)
        
        self.key_dropdowns.append((row_frame, d_cb, e_cb))

    def remove_key_row(self):
        if len(self.key_dropdowns) > 1:
            frame, _, _ = self.key_dropdowns.pop()
            frame.destroy()
            
    def get_selected_keys(self):
        dk, ek = [], []
        for _, d_cb, e_cb in self.key_dropdowns:
            if d_cb.get() and e_cb.get():
                dk.append(d_cb.get())
                ek.append(e_cb.get())
        return dk, ek

    def load_headers(self):
        self.log("Loading headers...")
        enc = self.encoding_cb.get()
        
        try:
            if self.drm_file_var.get():
                df = pd.read_csv(self.drm_file_var.get(), encoding=enc, nrows=1, dtype=str)
                self.drm_headers = df.columns.tolist()
            if self.edmcs_file_var.get():
                df = pd.read_csv(self.edmcs_file_var.get(), encoding=enc, nrows=1, dtype=str)
                self.edmcs_headers = df.columns.tolist()
                
            # Update key dropdowns
            for _, d_cb, e_cb in self.key_dropdowns:
                d_cb['values'] = self.drm_headers
                e_cb['values'] = self.edmcs_headers
                
            # Populate Comparison Fields
            self.populate_compare_fields()
            self.log("Headers loaded successfully.")
            
        except Exception as e:
            messagebox.showerror("Error", str(e))
            self.log("Error loading headers.")

    def populate_compare_fields(self):
        # Clear existing
        for widget in self.scrollable_frame.winfo_children():
            widget.destroy()
        self.field_vars = []
        self.available_pairs = []
        
        dk, ek = self.get_selected_keys()
        
        try:
            if self.mapping_mode_var.get() == "yes" and self.mapping_file_var.get():
                self.available_pairs = get_mapping_pairs(self.mapping_file_var.get(), self.drm_headers, self.edmcs_headers)
            else:
                for h in self.drm_headers:
                    if h in self.edmcs_headers:
                        self.available_pairs.append({'drm': h, 'edmcs': h, 'rule': ''})
                        
            # Filter out keys
            pairs = [p for p in self.available_pairs if p['drm'] not in dk and p['edmcs'] not in ek]
            
            for i, p in enumerate(pairs):
                var = tk.BooleanVar(value=True)
                self.field_vars.append((var, p))
                lbl = f"DRM: {p['drm']} | EDMCS: {p['edmcs']} | Rule: {p['rule']}"
                cb = ttk.Checkbutton(self.scrollable_frame, text=lbl, variable=var)
                cb.pack(anchor="w", padx=5, pady=1)
                
        except Exception as e:
            messagebox.showerror("Error", str(e))

    def set_all_fields(self, val):
        for var, _ in self.field_vars:
            var.set(val)

    def run_comparison_thread(self):
        self.run_btn.config(state="disabled")
        threading.Thread(target=self.execute_engine, daemon=True).start()
        
    def execute_engine(self):
        try:
            # Build Config
            dk, ek = self.get_selected_keys()
            if not dk:
                raise ValueError("Select at least one complete Key Column pair.")
            
            selected_fields = [p for var, p in self.field_vars if var.get()]
            
            config = {
                "drm_file": self.drm_file_var.get(),
                "edmcs_file": self.edmcs_file_var.get(),
                "mapping_file": self.mapping_file_var.get(),
                "calc_props_file": self.calc_file_var.get(),
                "drm_keys": dk,
                "edmcs_keys": ek,
                "mapping_mode": self.mapping_mode_var.get(),
                "viewpoint_name": self.vp_var.get(),
                "encoding": self.encoding_cb.get(),
                "selected_fields": selected_fields
            }
            
            run_comparison(config, callback=self.log)
            messagebox.showinfo("Success", "Comparison completed successfully! Check outputs folder.")
            
        except Exception as e:
            self.log(f"Error: {str(e)}")
            messagebox.showerror("Error", str(e))
        finally:
            self.run_btn.config(state="normal")

if __name__ == "__main__":
    app = App()
    app.mainloop()
