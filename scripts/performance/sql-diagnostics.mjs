import { createHash } from 'node:crypto';

const DEFAULT_MAX_QUERIES = 20;
const DEFAULT_TIMEOUT_MS = 5000;
const PLAN_NUMERIC_FIELDS = {
  'Actual Rows': 'actualRows',
  'Actual Loops': 'actualLoops',
  'Actual Startup Time': 'actualStartupTime',
  'Actual Total Time': 'actualTotalTime',
  'Startup Cost': 'startupCost',
  'Total Cost': 'totalCost',
  'Plan Rows': 'planRows',
  'Shared Hit Blocks': 'sharedHitBlocks',
  'Shared Read Blocks': 'sharedReadBlocks',
  'Temp Read Blocks': 'tempReadBlocks',
  'Temp Written Blocks': 'tempWrittenBlocks',
};
const NODE_TYPES = new Set([
  'Aggregate',
  'Append',
  'Bitmap Heap Scan',
  'Bitmap Index Scan',
  'BitmapAnd',
  'BitmapOr',
  'CTE Scan',
  'Custom Scan',
  'Foreign Scan',
  'Function Scan',
  'Gather',
  'Gather Merge',
  'Group',
  'Hash',
  'Hash Join',
  'Incremental Sort',
  'Index Only Scan',
  'Index Scan',
  'Limit',
  'Materialize',
  'Memoize',
  'Merge Append',
  'Merge Join',
  'Nested Loop',
  'Parallel Append',
  'ProjectSet',
  'Recursive Union',
  'Result',
  'Seq Scan',
  'SetOp',
  'Sort',
  'Subquery Scan',
  'Table Function Scan',
  'Tid Scan',
  'Unique',
  'Values Scan',
  'WindowAgg',
  'WorkTable Scan',
]);

function checkSafeSelect(sql) {
  if (typeof sql !== 'string' || !/^\s*select\b/i.test(sql)) return false;
  if (/;|--|\/\*|\*\/|'|\$[a-z_][a-z_0-9]*\$|\$\$/i.test(sql)) return false;
  if (
    /\b(?:with|insert|update|delete|merge|into|copy|call|do|alter|create|drop|truncate|for\s+(?:update|share|no\s+key\s+update|key\s+share))\b/i.test(
      sql,
    )
  )
    return false;
  return true;
}

function toPlanNode(source) {
  if (typeof source !== 'object' || source === null || Array.isArray(source)) return null;
  const node = {};
  if (NODE_TYPES.has(source['Node Type'])) node.nodeType = source['Node Type'];
  for (const [field, target] of Object.entries(PLAN_NUMERIC_FIELDS)) {
    if (typeof source[field] === 'number' && Number.isFinite(source[field])) node[target] = source[field];
  }
  if (Array.isArray(source.Plans)) node.children = source.Plans.map(toPlanNode).filter((child) => child !== null);
  return node;
}

function toPlan(rows) {
  const payload = rows?.[0]?.['QUERY PLAN'];
  const root = Array.isArray(payload) ? payload[0] : null;
  if (typeof root !== 'object' || root === null || Array.isArray(root) || !root.Plan) return null;
  const plan = { root: toPlanNode(root.Plan) };
  if (plan.root === null) return null;
  if (typeof root['Planning Time'] === 'number' && Number.isFinite(root['Planning Time'])) plan.planningTime = root['Planning Time'];
  if (typeof root['Execution Time'] === 'number' && Number.isFinite(root['Execution Time'])) plan.executionTime = root['Execution Time'];
  return plan;
}

export async function collectSqlDiagnostics({ queries, execute, maxQueries = DEFAULT_MAX_QUERIES, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (
    !Array.isArray(queries) ||
    typeof execute !== 'function' ||
    !Number.isInteger(maxQueries) ||
    maxQueries < 0 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0
  ) {
    throw new TypeError('Invalid SQL diagnostics configuration');
  }
  const results = [];
  for (const query of queries.slice(0, maxQueries)) {
    const sql = typeof query?.sql === 'string' ? query.sql : '';
    const queryId = createHash('sha256').update(sql).digest('hex');
    if (!checkSafeSelect(sql) || !Array.isArray(query?.parameters)) {
      results.push({ queryId, status: 'skipped', reason: 'UNSUPPORTED_SQL' });
      continue;
    }
    try {
      const rows = await execute(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`, query.parameters, { timeoutMs });
      const plan = toPlan(rows);
      if (plan === null) {
        results.push({ queryId, status: 'failed', reason: 'INVALID_PLAN' });
        continue;
      }
      results.push({ queryId, status: 'collected', plan });
    } catch (error) {
      const reason = error?.code === '57014' ? 'TIMEOUT' : 'EXECUTION_FAILED';
      results.push({ queryId, status: 'failed', reason });
    }
  }
  const limited = queries.length > maxQueries;
  const countCollected = results.filter((result) => result.status === 'collected').length;
  let status = 'partial';
  if (countCollected === 0) status = 'unavailable';
  else if (!limited && countCollected === results.length) status = 'complete';
  return { status, capturedCount: queries.length, processedCount: results.length, limited, queries: results };
}
