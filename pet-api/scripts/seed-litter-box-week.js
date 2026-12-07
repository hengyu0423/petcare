// ======================================================
// 貓砂盆「本週示範資料」種子腳本
//
// 目的：總審 / Demo 時「今日貓砂盆使用」與「近 7 天平常基準」不要是空的。
//       會補「上週一 ~ 本週日」，同時滿足：
//         - 今天有紀錄（次數、如廁時間中位數、迷你長條圖）
//         - 近 7 天（不含今天）有 ≥ 5 筆，基準中位數才算得出來
//
// 用法（在 pet-api 目錄）：
//   node scripts/seed-litter-box-week.js          補上週一 ~ 本週日
//   node scripts/seed-litter-box-week.js --undo   刪掉這支腳本補的資料
//
// 注意：
//   - 只寫 type_source = 'manual'，正式的相機資料（auto）不會被動到。
//   - 重複執行會先刪掉同範圍的 manual 資料再重寫，不會疊加。
//   - 今天只補「已經發生的時間」，不會產生未來時刻的紀錄。
//   - 本週還沒到的日子會先寫好，總審當天打開就有資料。
// ======================================================

const path = require('path')

require('dotenv').config({ path: path.join(__dirname, '..', '.env') })

const UNDO = process.argv.includes('--undo')
const CAMERA_ID = process.env.LITTER_BOX_CAMERA_ID || 'cam2'
const TIMEZONE = 'Asia/Taipei'

// 一天的基本作息：兩次尿尿 → 一次排便 → 一次尿尿
const PLAN = [
  { time: '07:45', type: 'urine', seconds: 33 },
  { time: '12:20', type: 'urine', seconds: 39 },
  { time: '17:10', type: 'poop', seconds: 88 },
  { time: '21:40', type: 'urine', seconds: 36 }
]

const pad = n => String(n).padStart(2, '0')

function addDays(isoDate, n) {
  const d = new Date(isoDate + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// 每天時間與秒數都略有不同，看起來才不像複製貼上
function planForDay(dayIndex) {
  const minuteShift = (dayIndex * 7) % 21

  const visits = PLAN.map((item, i) => {
    const [h, m] = item.time.split(':').map(Number)
    const total = h * 60 + m + minuteShift
    const seconds =
      item.type === 'urine'
        ? item.seconds + (((dayIndex * 3 + i * 2) % 7) - 3)
        : item.seconds + (((dayIndex * 5) % 11) - 5)

    return {
      time: `${pad(Math.floor(total / 60))}:${pad(total % 60)}`,
      type: item.type,
      seconds
    }
  })

  // 每 5 天有一天只上三次廁所，次數不要每天都一樣
  if (dayIndex % 5 === 3) visits.pop()

  return visits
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
         (date_trunc('week', NOW() AT TIME ZONE $1))::date::text AS monday,
         to_char(NOW() AT TIME ZONE $1, 'HH24:MI') AS now_time`,
      [TIMEZONE]
    )

    const { today, monday, now_time: nowTime } = meta.rows[0]
    const rangeStart = addDays(monday, -7)
    const rangeEnd = addDays(monday, 6)

    console.log(`台北今天：${today} ${nowTime}`)
    console.log(`本週一：${monday}，資料範圍：${rangeStart} ~ ${rangeEnd}，相機：${CAMERA_ID}`)

    if (UNDO) {
      const preview = await pool.query(
        `SELECT date, COUNT(*)::int AS n
           FROM litter_box_visits
          WHERE camera_id = $1
            AND type_source = 'manual'
            AND date BETWEEN $2::date AND $3::date
          GROUP BY date ORDER BY date`,
        [CAMERA_ID, rangeStart, rangeEnd]
      )
      console.log('將刪除的示範資料：')
      console.table(preview.rows)

      const del = await pool.query(
        `DELETE FROM litter_box_visits
          WHERE camera_id = $1
            AND type_source = 'manual'
            AND date BETWEEN $2::date AND $3::date`,
        [CAMERA_ID, rangeStart, rangeEnd]
      )
      console.log(`已刪除 ${del.rowCount} 筆`)
      return
    }

    // 先清掉同範圍的舊示範資料，重跑不會重複
    const cleared = await pool.query(
      `DELETE FROM litter_box_visits
        WHERE camera_id = $1
          AND type_source = 'manual'
          AND date BETWEEN $2::date AND $3::date`,
      [CAMERA_ID, rangeStart, rangeEnd]
    )
    if (cleared.rowCount > 0) console.log(`先清掉舊示範資料 ${cleared.rowCount} 筆`)

    let inserted = 0
    let skippedFuture = 0

    for (let i = 0; i <= 13; i++) {
      const dateISO = addDays(rangeStart, i)
      const isToday = dateISO === today
      let dayInserted = 0

      // 今天（含）以後才需要判斷「時間是否還沒到」
      const isFutureDay = dateISO > today

      for (const item of planForDay(i)) {
        if (isToday && item.time > nowTime) {
          skippedFuture++
          continue
        }

        // 未來日整天先寫好（總審當天就有資料），但標記為 manual 方便清除
        const localTs = `${dateISO} ${item.time}:00`

        const res = await pool.query(
          `INSERT INTO litter_box_visits
             (camera_id, pet_type, entered_at, exited_at,
              duration_seconds, visit_type, type_source, date)
           VALUES (
             $1, 'cat',
             ($2::timestamp AT TIME ZONE $3),
             ($2::timestamp AT TIME ZONE $3) + ($4 * INTERVAL '1 second'),
             $4, $5, 'manual', $6::date
           )`,
          [CAMERA_ID, localTs, TIMEZONE, item.seconds, item.type, dateISO]
        )

        inserted += res.rowCount
        dayInserted += res.rowCount
      }

      if (dayInserted > 0) {
        const tag = isFutureDay ? '（預先寫入）' : isToday ? '（今天，只寫已發生）' : ''
        console.log(`  ${dateISO}：${dayInserted} 筆 ${tag}`)
      }
    }

    console.log(
      `\n共新增 ${inserted} 筆示範資料（type_source='manual'）` +
        (skippedFuture ? `，今天略過 ${skippedFuture} 筆還沒到的時段` : '')
    )

    const summary = await pool.query(
      `SELECT date,
              COUNT(*)::int AS visits,
              COUNT(*) FILTER (WHERE visit_type = 'urine')::int AS urine,
              COUNT(*) FILTER (WHERE visit_type = 'poop')::int AS poop,
              ROUND(AVG(duration_seconds))::int AS avg_seconds
         FROM litter_box_visits
        WHERE camera_id = $1
          AND date BETWEEN $2::date AND $3::date
        GROUP BY date ORDER BY date`,
      [CAMERA_ID, rangeStart, rangeEnd]
    )
    console.table(summary.rows)

    // 跟 API 一樣的「今天」與「近 7 天基準」檢查
    const check = await pool.query(
      `SELECT
         (SELECT COUNT(*)::int FROM litter_box_visits
           WHERE camera_id = $1 AND date = (NOW() AT TIME ZONE $2)::date) AS today_visits,
         (SELECT ROUND(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY duration_seconds))::int
            FROM litter_box_visits
           WHERE camera_id = $1
             AND date < (NOW() AT TIME ZONE $2)::date
             AND date >= (NOW() AT TIME ZONE $2)::date - 7
             AND duration_seconds IS NOT NULL) AS baseline_median_seconds`,
      [CAMERA_ID, TIMEZONE]
    )
    console.log('API 檢查：', check.rows[0])
  } finally {
    await pool.end()
  }
}

main().catch(err => {
  console.error('失敗：', err.message)
  process.exit(1)
})
