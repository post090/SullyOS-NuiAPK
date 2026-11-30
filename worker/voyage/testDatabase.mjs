import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { URL as FileURL } from 'node:url';
import { onTestFinished } from 'vitest';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');

export function fixture() {
  const sql = new DatabaseSync(':memory:');
  onTestFinished(() => sql.close());
  const applySchema = () => sql.exec(readFileSync(new FileURL('./schema.sql', import.meta.url), 'utf8'));
  applySchema();
  const db = {
    prepare(query) {
      return {
        bind(...params) {
          const statement = sql.prepare(query);
          return {
            run: () => statement.run(...params),
            first: () => statement.get(...params),
            all: () => ({ results: statement.all(...params) }),
          };
        },
      };
    },
    batch(statements) {
      sql.exec('BEGIN');
      try {
        for (const s of statements) s.run();
        sql.exec('COMMIT');
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const grants = [{ id: 'test-grant', scope: ['travel:plan'] }];
  return {
    DB: db,
    applySchema,
    EVENT_ENCRYPTION_KEY: btoa('k'.repeat(32)),
    grants,
    OAUTH_PROVIDER: { listUserGrants: async () => ({ items: grants }) },
  };
}
