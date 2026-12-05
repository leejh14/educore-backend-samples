import process from 'node:process';
import { createFingerprint } from './config.mjs';

const IDENTIFIER_PATTERN = /^[a-z_][a-z0-9_]*$/i;
const INVALID_DATASET = 'Invalid dataset preflight configuration';

export function validateDataset(dataset) {
  if (dataset === undefined) return;
  if (
    dataset === null ||
    typeof dataset !== 'object' ||
    Array.isArray(dataset) ||
    typeof dataset.id !== 'string' ||
    dataset.id.length === 0 ||
    typeof dataset.version !== 'string' ||
    dataset.version.length === 0 ||
    !Array.isArray(dataset.checks) ||
    dataset.checks.length === 0 ||
    dataset.checks.length > 20
  )
    throw new Error(INVALID_DATASET);
  const names = new Set();
  for (const check of dataset.checks) {
    if (
      check === null ||
      typeof check !== 'object' ||
      typeof check.name !== 'string' ||
      check.name.length === 0 ||
      names.has(check.name) ||
      typeof check.table !== 'string' ||
      !IDENTIFIER_PATTERN.test(check.table) ||
      check.where === null ||
      typeof check.where !== 'object' ||
      Array.isArray(check.where)
    )
      throw new Error(INVALID_DATASET);
    names.add(check.name);
    for (const [column, value] of Object.entries(check.where)) {
      if (
        !IDENTIFIER_PATTERN.test(column) ||
        !(
          value === null ||
          typeof value === 'string' ||
          typeof value === 'boolean' ||
          (typeof value === 'number' && Number.isFinite(value))
        )
      )
        throw new Error(INVALID_DATASET);
    }
    if (check.minRows === undefined && check.maxRows === undefined) throw new Error(INVALID_DATASET);
    for (const key of ['minRows', 'maxRows']) {
      if (check[key] !== undefined && (!Number.isSafeInteger(check[key]) || check[key] < 0)) throw new Error(INVALID_DATASET);
    }
    if (check.minRows !== undefined && check.maxRows !== undefined && check.minRows > check.maxRows) throw new Error(INVALID_DATASET);
  }
}

export async function checkDataset(dataset) {
  validateDataset(dataset);
  if (dataset === undefined) return null;
  const schema = process.env.DB_SCHEMA ?? 'public';
  if (!IDENTIFIER_PATTERN.test(schema)) throw new Error(INVALID_DATASET);
  const { default: pg } = await import('pg');
  const client = new pg.Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USERNAME,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    options: '-c default_transaction_read_only=on -c statement_timeout=5000 -c timezone=UTC',
  });
  try {
    await client.connect();
    const checks = [];
    for (const check of dataset.checks) {
      const parameters = [];
      const conditions = Object.entries(check.where).map(([column, value]) => {
        if (value === null) return `"${column}" IS NULL`;
        parameters.push(value);
        return `"${column}" = $${parameters.length}`;
      });
      const predicate = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
      const result = await client.query(`SELECT count(*) AS total FROM "${schema}"."${check.table}"${predicate}`, parameters);
      const actualRows = Number(result.rows[0].total);
      if (!Number.isSafeInteger(actualRows)) throw new Error(INVALID_DATASET);
      checks.push({
        name: check.name,
        actualRows,
        minRows: check.minRows,
        maxRows: check.maxRows,
        passed: actualRows >= (check.minRows ?? 0) && actualRows <= (check.maxRows ?? Number.MAX_SAFE_INTEGER),
      });
    }
    return {
      id: dataset.id,
      version: dataset.version,
      definitionFingerprint: createFingerprint(dataset),
      checks,
      passed: checks.every((check) => check.passed),
    };
  } catch {
    throw new Error('Dataset preflight could not be completed. Check the local connection and dataset specification.');
  } finally {
    await client.end();
  }
}
