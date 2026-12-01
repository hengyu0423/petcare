-- ======================================================
-- Email 通知（Resend）
--
-- 1. notification_deliveries：每次站外發送都留一筆紀錄
-- 2. 修正 notifications_type_check 缺少 weekly_report_ready 的問題
--
-- 正常情況下後端啟動時 initDB() 會自動執行，
-- 這個檔案是給手動部署／文件參考用。
-- ======================================================

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  notification_id BIGINT REFERENCES notifications(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  channel VARCHAR(20) NOT NULL,
  recipient VARCHAR(255) NOT NULL,
  dedup_key TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  provider_id VARCHAR(120),
  error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE notification_deliveries
  ADD COLUMN IF NOT EXISTS dedup_key TEXT;

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_notification
ON notification_deliveries(notification_id);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_dedup
ON notification_deliveries(user_id, channel, dedup_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notification_deliveries_status
ON notification_deliveries(status, created_at);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'notifications_type_check'
      AND pg_get_constraintdef(oid) LIKE '%weekly_report_ready%'
  ) THEN
    ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
    ALTER TABLE notifications ADD CONSTRAINT notifications_type_check
      CHECK (type IN (
        'camera_missing',
        'camera_reappeared',
        'health_alert',
        'weekly_report_ready',
        'feeding_reminder',
        'system'
      ));
  END IF;
END $$;
