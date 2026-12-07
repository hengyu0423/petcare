// ======================================================
// 攝影機（Camera 1 行為紀錄）示範資料
//
// 用途：讓健康週報的「活動／心情分布」與行為紀錄不要是空的。
//       會補「上週一 ~ 本週日」，但：
//         - 不動今天（今天的資料由實際攝影機產生）
//         - 某天已經有 ≥ 100 筆真實紀錄就跳過，不硬塞
//
// 用法（在 pet-api 目錄）：
//   node scripts/seed-camera-week.js          補缺少的日期
//   node scripts/seed-camera-week.js --undo   只刪這支腳本補的資料
//
// 怎麼認出是腳本補的：
//   真實資料的 aspect_ratio 是畫面寬高比（大約 1.0 ~ 2.0），
//   這支腳本固定寫 aspect_ratio = 9.99 當標記，--undo 只刪這個值，
//   不會誤刪真正的攝影機紀錄。
// ======================================================

const path = require('path')

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

const UNDO = process.argv.includes('--undo')
const CAMERA_ID = 'cam_1'
const TIMEZONE = 'Asia/Taipei'
const MARKER_ASPECT_RATIO = 9.99
const MIN_REAL_RECORDS = 100 // 這天已有這麼多筆就不再補

// 一天的行為作息：時間帶 → 心情、行為、活動量範圍、每幾分鐘一筆
const DAILY_PLAN = [
  { from: 0, to: 5, step: 30, mood: '休息 / 放鬆', behavior: '休息中', move: [1, 8] },
  { from: 6, to: 9, step: 10, mood: '活躍', behavior: '跑跳 / 活動中', move: [55, 90] },
  { from: 10, to: 11, step: 10, mood: '好奇 / 探索', behavior: '走動 / 探索中', move: [40, 70] },
  { from: 12, to: 14, step: 15, mood: '休息 / 放鬆', behavior: '休息中', move: [3, 12] },
  { from: 15, to: 17, step: 10, mood: '觀察', behavior: '坐姿 / 站立', move: [15, 35] },
  { from: 18, to: 20, step: 10, mood: '好奇 / 探索', behavior: '走動 / 探索中', move: [45, 80] },
  { from: 21, to: 23, step: 15, mood: '平靜', behavior: '靜止放鬆', move: [4, 18] }
]

const pad = n => String(n).padStart(2, '0')

function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// 固定種子的偽隨機，重跑不會每次都不一樣
function rand(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453
  return x - Math.floor(x)
}

function buildDay(dateISO, dayIndex) {
  const rows = []

  for (const block of DAILY_PLAN) {
    for (let hour = block.from; hour <= block.to; hour++) {
      for (let minute = 0; minute < 60; minute += block.step) {
        const seq = dayIndex * 1000 + hour * 60 + minute
        const jitter = Math.floor(rand(seq) * 7) - 3
        const total = Math.max(0, Math.min(23 * 60 + 59, hour * 60 + minute + jitter))

        // 傍晚偶爾出現跑跳，不要每天都同一種分布
        let { mood, behavior, move } = block
        if (hour >= 18 && rand(seq + 7) < 0.3) {
          mood = '活躍'
          behavior = '跑跳 / 活動中'
          move = [60, 95]
        }

        const movement = Math.round(move[0] + rand(seq + 11) * (move[1] - move[0]))
        const confidence = 72 + Math.floor(rand(seq + 13) * 25)

        rows.push({
          localTs: `${dateISO} ${pad(Math.floor(total / 60))}:${pad(total % 60)}:00`,
          mood,
          behavior,
          movement,
          confidence
        })
      }
    }
  }

  return rows
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('缺少 DATABASE_URL（請設定在 pet-api/.env）')
  }

  const pool = require('../src/db')

  try {
    const meta = await pool.query(
      `SELECT
         (NOW() AT TIME ZONE $1)::date::text AS today,
         (date_trunc('week', NOW() AT TIME ZONE $1))::date::text AS monday`,
      [TIMEZONE]
    )
    const { today, monday } = meta.rows[0]
    const rangeStart = addDays(monday, -7)
    const rangeEnd = addDays(monday, 6)

    console.log(`台北今天：${today}（不補）`)
    console.log(`範圍：${rangeStart} ~ ${rangeEnd}，相機：${CAMERA_ID}`)

    if (UNDO) {
      const del = await pool.query(
        `DELETE FROM camera_records
          WHERE camera_id = $2
            AND aspect_ratio = $3
            AND recorded_at >= ($4::date::timestamp AT TIME ZONE $1)
            AND recorded_at < (($5::date + INTERVAL '1 day')::timestamp AT TIME ZONE $1)`,
        [TIMEZONE, CAMERA_ID, MARKER_ASPECT_RATIO, rangeStart, rangeEnd]
      )
      console.log(`已刪除 ${del.rowCount} 筆示範資料`)
      return
    }

    // 每天現有筆數（排除腳本自己的標記）
    const existing = await pool.query(
      `SELECT (recorded_at AT TIME ZONE $1)::date::text AS date,
              COUNT(*) FILTER (WHERE aspect_ratio IS DISTINCT FROM $2)::int AS real_n
         FROM camera_records
        WHERE camera_id = $3
          AND recorded_at >= ($4::date::timestamp AT TIME ZONE $1)
          AND recorded_at < (($5::date + INTERVAL '1 day')::timestamp AT TIME ZONE $1)
        GROUP BY 1`,
      [TIMEZONE, MARKER_ASPECT_RATIO, CAMERA_ID, rangeStart, rangeEnd]
    )
    const realCount = Object.fromEntries(existing.rows.map(r => [r.date, r.real_n]))

    const owner = await pool.query('SELECT id FROM users ORDER BY id ASC LIMIT 1')
    const userId = owner.rows[0]?.id
    if (!userId) throw new Error('系統中沒有使用者，無法寫入（user_id 必填）')

    let inserted = 0
    let dayIndex = 0

    for (let d = rangeStart; d <= rangeEnd; d = addDays(d, 1), dayIndex++) {
      if (d === today) {
        console.log(`  ${d}：今天，跳過`)
        continue
      }

      const real = realCount[d] || 0
      if (real >= MIN_REAL_RECORDS) {
        console.log(`  ${d}：已有 ${real} 筆真實紀錄，跳過`)
        continue
      }

      const rows = buildDay(d, dayIndex)

      // 分批寫入，避免一次帶太多參數
      for (let i = 0; i < rows.length; i += 120) {
        const chunk = rows.slice(i, i + 120)
        const res = await pool.query(
          `INSERT INTO camera_records
             (user_id, camera_id, detected_type, mood, behavior,
              confidence, aspect_ratio, movement, recorded_at)
           SELECT $1, $2, 'cat',
                  t.mood, t.behavior, t.confidence, $3, t.movement,
                  (t.local_ts::timestamp AT TIME ZONE $4)
             FROM unnest($5::text[], $6::text[], $7::int[], $8::int[], $9::text[])
                  AS t(mood, behavior, confidence, movement, local_ts)`,
          [
            userId,
            CAMERA_ID,
            MARKER_ASPECT_RATIO,
            TIMEZONE,
            chunk.map(r => r.mood),
            chunk.map(r => r.behavior),
            chunk.map(r => r.confidence),
            chunk.map(r => r.movement),
            chunk.map(r => r.localTs)
          ]
        )
        inserted += res.rowCount
      }

      console.log(`  ${d}：補 ${rows.length} 筆（原本 ${real} 筆）`)
    }

    console.log(`\n共新增 ${inserted} 筆示範資料`)

    const summary = await pool.query(
      `SELECT (recorded_at AT TIME ZONE $1)::date::text AS date,
              COUNT(*)::int AS total,
              COUNT(*) FILTER (WHERE aspect_ratio = $2)::int AS seeded,
              COUNT(DISTINCT mood)::int AS moods
         FROM camera_records
        WHERE camera_id = $3
          AND recorded_at >= ($4::date::timestamp AT TIME ZONE $1)
          AND recorded_at < (($5::date + INTERVAL '1 day')::timestamp AT TIME ZONE $1)
        GROUP BY 1 ORDER BY 1`,
      [TIMEZONE, MARKER_ASPECT_RATIO, CAMERA_ID, rangeStart, rangeEnd]
    )
    console.table(summary.rows)
  } finally {
    await pool.end()
  }
}

main().catch(err => {
  console.error('失敗：', err.message)
  process.exit(1)
})
