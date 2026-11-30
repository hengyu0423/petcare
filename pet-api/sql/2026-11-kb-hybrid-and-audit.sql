-- 混合檢索與回覆防護審計（2026-11）
-- 不變動既有 kb_documents / kb_chunks 表結構。
-- 關鍵字檢索採 STRPOS 子串比對 + IDF（在 knowledge.js 內計算），
-- 因此不需要安裝 pg_trgm，也不需要額外的 GIN 索引。
-- 本 migration 只建立最小版審計表；未執行時知識庫與回覆流程仍可正常運作，
-- logKbAuditAsync 會在 console 警告一次後略過寫入。

CREATE TABLE IF NOT EXISTS kb_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  pet_id VARCHAR(64),
  species VARCHAR(16),
  user_query TEXT NOT NULL,
  matched_slugs TEXT[] NOT NULL DEFAULT '{}',
  match_sources TEXT[] NOT NULL DEFAULT '{}', -- 'vector' | 'keyword' | 'hybrid'
  top_distance DOUBLE PRECISION,              -- 本次檢索最近的餘弦距離（找知識庫盲區）
  triggered_guards TEXT[] NOT NULL DEFAULT '{}',
  latency_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kb_audit_logs_created_at
  ON kb_audit_logs (created_at DESC);
