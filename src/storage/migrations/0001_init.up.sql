-- 观微（Guanwei）M1 — 0001 初始表结构（前向迁移，PostgreSQL 16+）
-- 由 src/storage/migrations.mjs 在事务内执行；幂等：IF NOT EXISTS。

CREATE TABLE IF NOT EXISTS gw_spans (
  project_id text NOT NULL,
  trace_id text NOT NULL CHECK (trace_id ~ '^[0-9a-f]{32}$'),
  span_id text NOT NULL CHECK (span_id ~ '^[0-9a-f]{16}$'),
  parent_span_id text NULL CHECK (parent_span_id IS NULL OR parent_span_id ~ '^[0-9a-f]{16}$'),
  collector_id text NOT NULL DEFAULT 'local',
  schema_version text NOT NULL DEFAULT '1.0',
  source_type text NOT NULL DEFAULT 'otlp',
  adapter_name text NOT NULL,
  adapter_version text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  status text NOT NULL CHECK (status IN ('ok', 'warn', 'error')),
  started_at timestamptz NOT NULL,
  ingested_at timestamptz NOT NULL DEFAULT now(),
  duration_ms double precision NOT NULL CHECK (duration_ms >= 0),
  model text NULL,
  tool_name text NULL,
  finish_reason text NULL,
  session_id text NULL,
  tokens jsonb NOT NULL DEFAULT '{}'::jsonb,
  payload_bytes bigint NULL,
  error_category text NULL,
  correlation_confidence text NOT NULL DEFAULT 'exact',
  field_sources jsonb NOT NULL DEFAULT '{}'::jsonb,
  unparsed_meta jsonb NULL,
  attributes jsonb NOT NULL DEFAULT '{}'::jsonb,
  resource jsonb NOT NULL DEFAULT '{}'::jsonb,
  events jsonb NOT NULL DEFAULT '[]'::jsonb,
  actor_hash text NULL,
  prompt_version text NULL,
  prompt_template_hash text NULL,
  rendered_prompt_hash text NULL,
  agent_config_hash text NULL,
  tool_schema_hash text NULL,
  code_commit text NULL,
  git_dirty boolean NULL,
  idempotency_key text NOT NULL,
  PRIMARY KEY (project_id, trace_id, span_id)
);

CREATE INDEX IF NOT EXISTS gw_spans_project_trace_idx ON gw_spans (project_id, trace_id, started_at, span_id);
CREATE INDEX IF NOT EXISTS gw_spans_project_started_idx ON gw_spans (project_id, started_at DESC, trace_id DESC);
CREATE INDEX IF NOT EXISTS gw_spans_project_error_idx ON gw_spans (project_id, trace_id) WHERE status = 'error';

CREATE TABLE IF NOT EXISTS gw_traces (
  project_id text NOT NULL,
  trace_id text NOT NULL,
  root_name text NULL,
  started_at timestamptz NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  span_count integer NOT NULL DEFAULT 0,
  error_count integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'ok',
  truncation_count integer NOT NULL DEFAULT 0,
  session_id text NULL,
  actor_hash text NULL,
  code_commit text NULL,
  git_dirty boolean NULL,
  prompt_template_hash text NULL,
  rendered_prompt_hash text NULL,
  PRIMARY KEY (project_id, trace_id)
);

CREATE INDEX IF NOT EXISTS gw_traces_project_started_idx ON gw_traces (project_id, started_at DESC, trace_id DESC);
