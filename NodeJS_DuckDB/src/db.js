import { DuckDBInstance } from '@duckdb/node-api';

export async function createDb() {
  const instance = await DuckDBInstance.create();
  const con = await instance.connect();
  return {
    async all(sql) {
      const result = await con.run(sql);
      return await result.getRowObjects();
    },
    async exec(sql) {
      await con.run(sql);
    },
    async close() {
      // @duckdb/node-api uses a FinalizationRegistry; explicit close is optional.
    },
  };
}

export const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
export const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;
