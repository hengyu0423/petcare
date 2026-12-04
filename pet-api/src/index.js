const express = require('express')
const cors = require('cors')
require('dotenv').config()

const pool = require('./db')
const app = express()
const PORT = process.env.PORT || 4000

const allowed = (process.env.CLIENT_URL || 'http://localhost:5173')
  .split(',').map(s => s.trim())
app.use(cors({ origin: allowed }))
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ limit: '10mb', extended: true }))

// 自動建立資料表
const initDB = async () => {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS pets (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(100) NOT NULL,
      species VARCHAR(50) NOT NULL,
      breed VARCHAR(100),
      gender VARCHAR(20) DEFAULT 'unknown',
      birth_date DATE,
      weight DECIMAL(5,2),
      avatar TEXT,
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS health_records (
      id SERIAL PRIMARY KEY,
      pet_id INTEGER REFERENCES pets(id) ON DELETE CASCADE,
      type VARCHAR(50) NOT NULL,
      title VARCHAR(200) NOT NULL,
      description TEXT,
      date DATE NOT NULL,
      next_date DATE,
      clinic VARCHAR(200),
      cost DECIMAL(10,2),
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS food_items (
      id SERIAL PRIMARY KEY,
      owner_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      name VARCHAR(200) NOT NULL,
      category VARCHAR(50) DEFAULT 'dry',
      brand VARCHAR(100),
      calories_per_100g DECIMAL(8,2),
      protein_pct DECIMAL(5,2),
      fat_pct DECIMAL(5,2),
      carb_pct DECIMAL(5,2),
      fiber_pct DECIMAL(5,2),
      is_preset BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS feeding_records (
      id SERIAL PRIMARY KEY,
      pet_id INTEGER REFERENCES pets(id) ON DELETE CASCADE,
      food_item_id INTEGER REFERENCES food_items(id) ON DELETE SET NULL,
      food_name VARCHAR(200) NOT NULL,
      amount_g DECIMAL(8,2) NOT NULL,
      calories DECIMAL(8,2),
      protein_g DECIMAL(8,2),
      fat_g DECIMAL(8,2),
      carb_g DECIMAL(8,2),
      fed_at TIMESTAMP NOT NULL DEFAULT NOW(),
      notes TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    );

    -- 餐次（早餐／午餐／晚餐／宵夜／自訂），讓餵食紀錄能對應每日餵食計畫
    ALTER TABLE feeding_records
      ADD COLUMN IF NOT EXISTS meal_type VARCHAR(30);

    -- 每日熱量建議範圍：每次估算都留下當天的計算基準，
    -- 之後體重更新只會影響今天，不會改寫過去的判斷。
    CREATE TABLE IF NOT EXISTS nutrition_targets (
      id SERIAL PRIMARY KEY,
      pet_id INTEGER NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      target_date DATE NOT NULL,
      weight_kg DECIMAL(6,2),
      target_kcal INTEGER NOT NULL,
      min_kcal INTEGER NOT NULL,
      max_kcal INTEGER NOT NULL,
      formula_version VARCHAR(40) NOT NULL DEFAULT 'pawcare-der-v1',
      basis JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (pet_id, target_date)
    );

    CREATE INDEX IF NOT EXISTS idx_nutrition_targets_pet_date
    ON nutrition_targets(pet_id, target_date DESC);
    CREATE TABLE IF NOT EXISTS health_consultations (
      id SERIAL PRIMARY KEY,
      pet_id INTEGER REFERENCES pets(id) ON DELETE CASCADE,
      role VARCHAR(10) NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS posts (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      image_url TEXT,
      pet_id INTEGER REFERENCES pets(id) ON DELETE SET NULL,
      likes_count INTEGER DEFAULT 0,
      comments_count INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS post_likes (
      id SERIAL PRIMARY KEY,
      post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(post_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS post_comments (
      id SERIAL PRIMARY KEY,
      post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      pet_id INTEGER REFERENCES pets(id) ON DELETE SET NULL,
      type VARCHAR(50) NOT NULL,
      title VARCHAR(120) NOT NULL,
      message TEXT NOT NULL,
      severity VARCHAR(20) NOT NULL DEFAULT 'info',
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      read_at TIMESTAMPTZ,
      event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_user
    ON notifications(user_id);

    CREATE INDEX IF NOT EXISTS idx_notifications_pet
    ON notifications(pet_id);

    CREATE INDEX IF NOT EXISTS idx_notifications_created
    ON notifications(created_at DESC);

    -- 舊版的 notifications_type_check 沒有 weekly_report_ready，
    -- 導致「週報完成」通知一直被資料庫擋掉（程式有 try/catch，所以只會在 log 看到）。
    -- 這裡只在需要時重建約束，避免每次 cold start 都鎖表。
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

    -- ======================================================
    -- 站外通知發送紀錄（Email 等通道）
    --
    -- dedup_key = type:petId:cameraId，用來做 Email 去重；
    -- 與 notifications 表的站內去重分開，這樣「只開 Email」的使用者
    -- 也仍然有防洗版。status: pending / sent / failed / skipped。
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

    -- ======================================================
    -- 健康諮詢 AI 與飲食管理整合
    -- 不新增資料表，直接擴充既有的 health_records
    -- ======================================================

    -- 原本程式有使用 severity，但建表語法裡沒有，這裡補上（已存在則略過）
    ALTER TABLE health_consultations
      ADD COLUMN IF NOT EXISTS severity VARCHAR(20);

    -- AI 回覆參考的知識庫來源：[{ slug, title, source, url }]，可為空
    ALTER TABLE health_consultations
      ADD COLUMN IF NOT EXISTS sources JSONB;

    ALTER TABLE health_records
      -- manual = 使用者手動新增；ai_consult = 健康諮詢 AI 自動記錄
      ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'manual',
      -- normal / urgent / emergency
      ADD COLUMN IF NOT EXISTS severity VARCHAR(20),
      -- 這筆健康事件是否與飲食有關
      ADD COLUMN IF NOT EXISTS diet_relevant BOOLEAN NOT NULL DEFAULT FALSE,
      -- 結構化飲食資訊：{ symptoms, dietNotes, avoidFoods, dietAdvice }
      ADD COLUMN IF NOT EXISTS diet_info JSONB NOT NULL DEFAULT '{}'::jsonb,
      -- 飲食注意事項的有效期限（含當天），過期後視為「已過去」
      ADD COLUMN IF NOT EXISTS diet_until DATE,
      -- 由哪幾則健康諮詢提問產生的紀錄：
      -- 刪除／重新編寫提問時，用來連帶清掉飲食管理、週報、通知裡的提醒
      ADD COLUMN IF NOT EXISTS consultation_ids INTEGER[] NOT NULL DEFAULT '{}';

    CREATE INDEX IF NOT EXISTS idx_health_records_pet_diet
    ON health_records(pet_id, date DESC)
    WHERE diet_relevant = TRUE;

    CREATE INDEX IF NOT EXISTS idx_health_records_consultation_ids
    ON health_records USING GIN (consultation_ids);

    -- 飼主的飲食偏好（用餐次數、主食類型、目標、避免的食物…），
    -- 存在既有的 pets 資料表，不另建資料表
    ALTER TABLE pets
      ADD COLUMN IF NOT EXISTS diet_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

    -- 使用者的通知偏好（哪些類型的通知要收），存在既有的 users 資料表
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS notification_preferences JSONB NOT NULL DEFAULT '{}'::jsonb;

    -- ======================================================
    -- 寵物體重紀錄（成長曲線）
    -- pets.weight 仍是「目前體重」，由程式永遠同步成日期最新的那一筆；
    -- 這張表保存歷史，同一隻寵物同一天只留一筆。
    -- ======================================================
    CREATE TABLE IF NOT EXISTS pet_weight_records (
      id SERIAL PRIMARY KEY,
      pet_id INTEGER NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      weight DECIMAL(6,2) NOT NULL,
      measured_on DATE NOT NULL,
      note VARCHAR(200),
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (pet_id, measured_on)
    );

    CREATE INDEX IF NOT EXISTS idx_pet_weight_records_pet_date
    ON pet_weight_records(pet_id, measured_on DESC);

    -- ======================================================
    -- Pet Cam 行為紀錄
    -- main.py 每 60 秒透過 POST /api/mood-records 寫入一筆，
    -- 用來顯示首頁「寵物近期狀態」與行為圖表。
    -- ======================================================
    CREATE TABLE IF NOT EXISTS pet_mood_records (
      id          BIGSERIAL PRIMARY KEY,
      pet_id      INTEGER NOT NULL REFERENCES pets(id) ON DELETE CASCADE,
      mood        VARCHAR(50)  NOT NULL,
      behavior    VARCHAR(100),
      confidence  SMALLINT,
      aspect_ratio DECIMAL(5,2),
      movement    INTEGER,
      recorded_at TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_pet_mood_records_pet_time
    ON pet_mood_records(pet_id, recorded_at DESC);

    -- ======================================================
    -- 攝影機獨立行為與歷史紀錄
    -- 以 Camera ID 和 User ID 為單位，不依賴 Pet ID
    -- ======================================================
    CREATE TABLE IF NOT EXISTS camera_records (
      id           BIGSERIAL PRIMARY KEY,
      user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      camera_id    VARCHAR(50) NOT NULL DEFAULT 'cam_1',
      detected_type VARCHAR(20) DEFAULT 'pet',
      mood         VARCHAR(50)  NOT NULL,
      behavior     VARCHAR(100),
      confidence   SMALLINT,
      aspect_ratio DECIMAL(5,2),
      movement     INTEGER,
      recorded_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_camera_records_user_cam_time
    ON camera_records(user_id, camera_id, recorded_at DESC);

    -- 放寬 pet_mood_records 的 pet_id 必填限制，增加 user_id 和 camera_id 欄位
    ALTER TABLE pet_mood_records ALTER COLUMN pet_id DROP NOT NULL;
    ALTER TABLE pet_mood_records ADD COLUMN IF NOT EXISTS user_id INTEGER REFERENCES users(id) ON DELETE CASCADE;
    ALTER TABLE pet_mood_records ADD COLUMN IF NOT EXISTS camera_id VARCHAR(50) DEFAULT 'cam_1';
    ALTER TABLE pet_mood_records ADD COLUMN IF NOT EXISTS detected_type VARCHAR(20) DEFAULT 'pet';

    -- ======================================================
    -- 貓砂盆進出紀錄
    --
    -- pet-camtwo.py 偵測到寵物進入畫面時建立一筆（exited_at 為 NULL），
    -- 離開時補上 exited_at 與停留秒數。
    -- 次數與停留時間都直接由這張表統計，重新啟動服務不會消失。
    -- ======================================================
    CREATE TABLE IF NOT EXISTS litter_box_visits (
      id               BIGSERIAL PRIMARY KEY,
      camera_id        VARCHAR(50) NOT NULL DEFAULT 'cam2',
      pet_type         VARCHAR(20) NOT NULL DEFAULT 'cat',
      entered_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      exited_at        TIMESTAMPTZ,
      -- 停留秒數：離開時才寫入
      duration_seconds INTEGER,
      -- urine = 尿尿、poop = 排便
      -- 相機分不出來，由停留時間推估（預設 < 45 秒 = 尿尿），可手動修正
      visit_type       VARCHAR(10),
      -- auto = 依停留時間推估、manual = 使用者手動指定
      type_source      VARCHAR(10) NOT NULL DEFAULT 'auto',
      -- 以台灣時間計算的日期，方便每日統計與跨日歸零
      date             DATE NOT NULL DEFAULT (NOW() AT TIME ZONE 'Asia/Taipei')::date,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE litter_box_visits
      ADD COLUMN IF NOT EXISTS visit_type VARCHAR(10),
      ADD COLUMN IF NOT EXISTS type_source VARCHAR(10) NOT NULL DEFAULT 'auto';

    -- 舊資料補上推估類型（停留 < 45 秒視為尿尿）
    UPDATE litter_box_visits
    SET visit_type = CASE
      WHEN duration_seconds < 45 THEN 'urine'
      ELSE 'poop'
    END
    WHERE visit_type IS NULL
      AND duration_seconds IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_litter_box_visits_cam_date
    ON litter_box_visits(camera_id, entered_at DESC);
  `)
  console.log('✅ 資料表準備完成')
}

initDB().catch(console.error)

app.use('/api/auth', require('./routes/auth'))
app.use('/api/pets', require('./routes/pets'))
app.use('/api/health-records', require('./routes/health'))
app.use('/api/expenses', require('./routes/expenses'))
app.use('/api/ai', require('./routes/ai'))
app.use('/api/food', require('./routes/food'))
app.use('/api/feeding', require('./routes/feeding'))
app.use('/api/consultations', require('./routes/consultations'))
app.use('/api/posts', require('./routes/posts'))
app.use('/api/mood-records', require('./routes/moodRecords'))
app.use('/api/camera-records', require('./routes/cameraRecords'))
app.use('/api/notifications', require('./routes/notifications'))
app.use('/api/pet-emotion', require('./routes/petEmotion'))
app.use('/api/assistant', require('./routes/assistant'))

// 貓砂盆進出紀錄（次數、停留時間）
// 舊的 /api/cat-count 也指向同一支 router，petCam 頁面不用改
app.use('/api/litter-box', require('./routes/litterBox'))
app.use('/api/cat-count', require('./routes/litterBox'))

app.get('/api/ping', async (_req, res) => {
  const result = await pool.query('SELECT NOW()')
  res.json({ ok: true, time: result.rows[0].now })
})

// 本機開發才自己監聽 port；在 Vercel 上由平台接手，只需要匯出 app
if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`🐾 API running on http://localhost:${PORT}`)

    // 每週一凌晨自動生成上一週的健康週報（WEEKLY_AUTOGEN=off 可關閉）
    try {
      require('./services/weeklyReportScheduler').start()
    } catch (err) {
      console.warn('⚠️ 自動週報排程啟動失敗：', err.message)
    }
  })
}

module.exports = app