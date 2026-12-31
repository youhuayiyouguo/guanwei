-- 观微（Guanwei）M1 — 0001 初始表结构回滚（后向迁移，PostgreSQL 16+）
-- 由 src/storage/migrations.mjs 在事务内按版本逆序执行；幂等：IF EXISTS。

DROP INDEX IF EXISTS gw_traces_project_started_idx;
DROP TABLE IF EXISTS gw_traces;
DROP INDEX IF EXISTS gw_spans_project_error_idx;
DROP INDEX IF EXISTS gw_spans_project_started_idx;
DROP INDEX IF EXISTS gw_spans_project_trace_idx;
DROP TABLE IF EXISTS gw_spans;
