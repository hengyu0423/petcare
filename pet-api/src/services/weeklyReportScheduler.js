// ======================================================
// 健康週報自動生成排程
//
// 每個禮拜一凌晨（預設 03:00，Asia/Taipei）自動幫上一週
// （上週一 ～ 上週日）有資料、而且還沒生成週報的寵物產生週報。
// 生成走的是前端同一條 /api/ai/weekly-report 路，
// 所以存檔與「週報已完成」通知的行為和手動按按鈕完全一樣。
//
// 設計重點（配合「不要無限回圈烧額度」的要求）：
// - 只有一條 setTimeout 鏈，一週只觸發一次，不是輪詢。
// - 每次執行最多處理 MAX_REPORTS_PER_RUN 隻寵物，逐筆串行，
//   避免一次打太多 Groq 請求超過 rate limit。
// - 已在該週有週報的寵物直接跳過，重複執行不會重複生成。
// - 只有在本機長時間執行的 server 才啟動（Vercel serverless
//   不適合排程，會由平台接手，不啟動）。
//
// 環境變數：
//   WEEKLY_AUTOGEN=off        關閉自動生成
//   WEEKLY_AUTOGEN_HOUR=0-23  執行時段（預設凌晨 3 點）
// ======================================================

const jwt = require('jsonwebtoken')
const pool = require('../db')

const TZ_OFFSET_MS = 8 * 60 * 60 * 1000 // Asia/Taipei 固定 UTC+8，沒有夏令時間
const MAX_REPORTS_PER_RUN = 30
const GAP_BETWEEN_REPORTS_MS = 1500
const PER_REQUEST_TIMEOUT_MS = 120_000
const CATCHUP_WINDOW_MS = 3 * 24 * 60 * 60 * 1000 // 開機補跑只補 3 天內的

let started = false
let running = false
let lastRunSlotKey = null

// ---------- 時間工具：一律以「台北牆上時間」算星期 ----------

function wallClock(nowMs) {
  return new Date(nowMs + TZ_OFFSET_MS)
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

function wallDateKey(date) {
  return (
    date.getUTCFullYear() +
    '-' +
    pad2(date.getUTCMonth() + 1) +
    '-' +
    pad2(date.getUTCDate())
  )
}

// 找「現在或之前最近一次」的排程點（週一 AUTOGEN_HOUR:00 的牆上時間）
function latestSlot(nowMs) {
  const hour = clampHour(
    Number(process.env.WEEKLY_AUTOGEN_HOUR)
  )

  const wall = wallClock(nowMs)

  const slot = new Date(wall.getTime())
  slot.setUTCHours(hour, 0, 0, 0)

  // 星期一 = 1：往回走到最近的週一
  const daysSinceMonday = (slot.getUTCDay() + 6) % 7
  slot.setUTCDate(slot.getUTCDate() - daysSinceMonday)

  // 這個週一的執行點還沒到 → 改取上一個週一
  if (slot.getTime() > wall.getTime()) {
    slot.setUTCDate(slot.getUTCDate() - 7)
  }

  // 牆上時間轉回真實時間戳
  return slot.getTime() - TZ_OFFSET_MS
}

function clampHour(value) {
  if (!Number.isInteger(value) || value < 0 || value > 23) return 3
  return value
}

// 由排程點算出它負責的週：上週一 ～ 上週日
function weekForSlot(slotRealMs) {
  const slotWall = new Date(slotRealMs + TZ_OFFSET_MS)

  const weekEnd = new Date(slotWall.getTime())
  weekEnd.setUTCDate(weekEnd.getUTCDate() - 1)

  const weekStart = new Date(slotWall.getTime())
  weekStart.setUTCDate(weekStart.getUTCDate() - 7)

  return {
    weekStart: wallDateKey(weekStart),
    weekEnd: wallDateKey(weekEnd)
  }
}

// ---------- 找出這週需要生成週報的寵物 ----------

async function findPetsNeedingReport(weekStart, weekEnd) {
  const result = await pool.query(
    `
    SELECT p.id, p.owner_id, p.name
    FROM pets p
    WHERE (
      EXISTS (
        SELECT 1 FROM feeding_records f
        WHERE f.pet_id = p.id
          AND f.fed_at >= $1::date
          AND f.fed_at < ($2::date + INTERVAL '1 day')
      )
      OR EXISTS (
        SELECT 1 FROM health_records h
        WHERE h.pet_id = p.id
          AND h.date >= $1::date
          AND h.date <= $2::date
      )
      OR EXISTS (
        SELECT 1 FROM health_consultations c
        WHERE c.pet_id = p.id
          AND c.created_at >= $1::date
          AND c.created_at < ($2::date + INTERVAL '1 day')
      )
    )
      AND NOT EXISTS (
        SELECT 1 FROM weekly_reports w
        WHERE w.pet_id = p.id
          AND w.week_start = $1::date
          AND w.week_end = $2::date
      )
    ORDER BY p.owner_id, p.id
    LIMIT $3
    `,
    [weekStart, weekEnd, MAX_REPORTS_PER_RUN]
  )

  return result.rows
}

// ---------- 幫單一隻寵物生成週報（打自己本機的 API） ----------

async function generateForPet(pet, weekStart, weekEnd) {
  const token = jwt.sign(
    {
      userId: pet.owner_id,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 600
    },
    process.env.JWT_SECRET || 'secret'
  )

  const port = process.env.PORT || 4000

  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    PER_REQUEST_TIMEOUT_MS
  )

  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/ai/weekly-report`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          petId: pet.id,
          weekStart,
          weekEnd
        }),
        signal: controller.signal
      }
    )

    if (!res.ok) {
      const body = await res.text().catch(() => '')
      console.warn(
        `⚠️ 自動週報 pet=${pet.id} 失敗 HTTP ${res.status}：`,
        body.slice(0, 200)
      )
      return false
    }

    return true
  } catch (err) {
    console.warn(
      `⚠️ 自動週報 pet=${pet.id} 失敗：`,
      err.message
    )
    return false
  } finally {
    clearTimeout(timer)
  }
}

// ---------- 一整輪的任務 ----------

async function runWeekJob(weekStart, weekEnd) {
  if (running) {
    console.log('⏭️ 自動週報任務已在執行中，略過這次觸發')
    return
  }

  running = true

  try {
    const pets = await findPetsNeedingReport(weekStart, weekEnd)

    if (pets.length === 0) {
      console.log(
        `✅ 自動週報 ${weekStart}~${weekEnd}：沒有需要生成的寵物`
      )
      return
    }

    console.log(
      `📝 自動週報 ${weekStart}~${weekEnd}：準備生成 ${pets.length} 隻`
    )

    let done = 0

    for (const pet of pets) {
      const ok = await generateForPet(pet, weekStart, weekEnd)
      if (ok) done += 1

      // 逐筆之間緩一下，避免連續打 Groq
      await new Promise(resolve =>
        setTimeout(resolve, GAP_BETWEEN_REPORTS_MS)
      )
    }

    console.log(
      `✅ 自動週報 ${weekStart}~${weekEnd}：完成 ${done}/${pets.length}`
    )
  } catch (err) {
    console.error('❌ 自動週報任務失敗：', err.message)
  } finally {
    running = false
  }
}

// 依排程點執行（同一個排程點一個 process 內只跑一次）
async function runForSlot(slotRealMs) {
  const slotKey = new Date(slotRealMs).toISOString()

  if (lastRunSlotKey === slotKey) return

  lastRunSlotKey = slotKey

  const { weekStart, weekEnd } = weekForSlot(slotRealMs)

  await runWeekJob(weekStart, weekEnd)
}

// ---------- 排程鏈：一條 setTimeout，一週一次 ----------

function scheduleNext() {
  const now = Date.now()
  const next = latestSlot(now) + 7 * 24 * 60 * 60 * 1000
  const delay = Math.max(next - now, 60_000)

  setTimeout(() => {
    runForSlot(next).finally(scheduleNext)
  }, delay).unref?.()

  console.log(
    `🕒 下次自動週報：${new Date(next).toISOString()}`
  )
}

function start() {
  if (started) return
  started = true

  if (
    process.env.WEEKLY_AUTOGEN === 'off' ||
    process.env.VERCEL
  ) {
    console.log('🚫 自動週報排程未啟動')
    return
  }

  // 開機補跑：如果這週的排程點已過、但還在補跑窗口內
  // （代表關機期間錯過了），立刻補一次。
  const slot = latestSlot(Date.now())
  const overdue = Date.now() - slot

  if (isWithinCatchupWindow(overdue)) {
    console.log('📌 補跑上一週的自動週報...')
    runForSlot(slot).catch(err =>
      console.error('❌ 補跑自動週報失敗：', err.message)
    )
  }

  scheduleNext()
}

function isWithinCatchupWindow(overdueMs) {
  return overdueMs >= 0 && overdueMs <= CATCHUP_WINDOW_MS
}

module.exports = {
  start,
  // 測試用：直接指定要生成的週
  runWeekJob,
  latestSlot,
  weekForSlot
}
