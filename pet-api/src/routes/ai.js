const router = require('express').Router()
const requireAuth = require('../middleware/auth')
const Groq = require('groq-sdk')
const pool = require('../db')
const { createNotification } = require('../services/notifications')
const { ageInMonths, formatAge } = require('../utils/petAge')
const {
  getDietEventsInRange,
  findFeedingConflicts,
  getDietAlerts
} = require('../services/dietInsights')

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY
})

router.use(requireAuth)

// ======================================================
// AI 健康分析
// POST /api/ai/health-analysis
// ======================================================

router.post('/health-analysis', async (req, res) => {
  const { pet, symptoms } = req.body

  if (!pet || !symptoms) {
    return res.status(400).json({
      success: false,
      error: '請提供寵物資料和症狀描述'
    })
  }

  try {
    const age = formatAge(ageInMonths(pet.birth_date)) || '年齡不明'

    const prompt = `
請根據以下寵物資料與症狀，提供簡短、直接的健康建議。

寵物資料：
名字：${pet.name}
種類：${pet.species}
品種：${pet.breed || '不明'}
性別：${pet.gender || '不明'}
年齡：${age}
體重：${pet.weight ? pet.weight + ' kg' : '不明'}

症狀：
${symptoms}

回答規則：
1. 只輸出最終答案。
2. 不要顯示思考過程、推理步驟或分析流程。
3. 使用繁體中文。
4. 不要重複寵物基本資料。
5. 回答控制在約 80～150 字。
6. 最多三個區塊。

格式：

**初步評估**
簡短說明目前可能的狀況。

**建議**
提供最重要的 1～2 個處理方式。

**就醫提醒**
只有需要時才說明什麼情況應就醫。
`

    const completion = await groq.chat.completions.create({
      model:
        process.env.GROQ_MODEL ||
        'openai/gpt-oss-20b',

      messages: [
        {
          role: 'system',
          content: `
你是一位寵物健康助手。

規則：
- 使用繁體中文。
- 回答簡短直接。
- 只輸出給飼主看的答案。
- 不輸出思考過程。
- 不輸出英文分析。
`
        },
        {
          role: 'user',
          content: prompt
        }
      ],

      temperature: 0.3,
      max_tokens: 300
    })

    const analysis =
      completion.choices?.[0]?.message?.content ||
      '無法取得分析結果'

    res.json({
      success: true,
      data: {
        analysis
      }
    })
  } catch (err) {
    console.error(
      'Groq health analysis error:',
      err
    )

    if (err.status === 429) {
      return res.status(429).json({
        success: false,
        error: 'AI 使用量目前已達限制，請稍後再試'
      })
    }

    res.status(500).json({
      success: false,
      error: 'AI 分析失敗，請稍後再試'
    })
  }
})

// ======================================================
// 日期工具
// ======================================================

function formatDate(date) {
  return date.toISOString().slice(0, 10)
}

function getCurrentWeek() {
  const now = new Date()
  const day = now.getDay()
  const diff = day === 0 ? -6 : 1 - day

  const start = new Date(now)
  start.setDate(now.getDate() + diff)

  const end = new Date(start)
  end.setDate(start.getDate() + 6)

  return {
    weekStart: formatDate(start),
    weekEnd: formatDate(end)
  }
}

// ======================================================
// AI 健康週報
// POST /api/ai/weekly-report
//
// body:
// {
//   petId,
//   weekStart,
//   weekEnd
// }
// ======================================================

router.post('/weekly-report', async (req, res) => {
  const petId = Number(
    req.body.petId || req.body.pet?.id
  )

  let {
    weekStart,
    weekEnd
  } = req.body

  if (!petId) {
    return res.status(400).json({
      success: false,
      error: '請提供 petId'
    })
  }

  if (!weekStart || !weekEnd) {
    const week = getCurrentWeek()

    weekStart = week.weekStart
    weekEnd = week.weekEnd
  }

  try {
    // ==================================================
    // 1. 寵物基本資料
    // ==================================================

    const petResult = await pool.query(`
      SELECT
        id,
        owner_id,
        name,
        species,
        breed,
        gender,
        birth_date,
        weight,
        notes
      FROM pets
      WHERE id = $1
        AND owner_id = $2
    `, [petId, req.userId])

    if (petResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: '找不到寵物'
      })
    }

    const pet = petResult.rows[0]

    // ==================================================
    // 2. 一週餵食紀錄
    // ==================================================

    const feedingResult = await pool.query(`
      SELECT
        food_name AS "foodName",
        amount_g AS "amountG",
        calories,
        protein_g AS "proteinG",
        fat_g AS "fatG",
        carb_g AS "carbG",
        fed_at AS "fedAt"
      FROM feeding_records
      WHERE pet_id = $1
        AND fed_at >= $2::date
        AND fed_at < ($3::date + INTERVAL '1 day')
      ORDER BY fed_at ASC
    `, [
      petId,
      weekStart,
      weekEnd
    ])

    // ==================================================
    // 3. 飲食統計
    // ==================================================

    const feedingSummaryResult =
      await pool.query(`
        SELECT
          COUNT(*)::int AS "feedingCount",
          COALESCE(
            SUM(calories),
            0
          )::float AS "totalCalories",

          COALESCE(
            SUM(protein_g),
            0
          )::float AS "totalProtein",

          COALESCE(
            SUM(fat_g),
            0
          )::float AS "totalFat",

          COALESCE(
            SUM(carb_g),
            0
          )::float AS "totalCarbs",

          COALESCE(
            SUM(amount_g),
            0
          )::float AS "totalAmount"

        FROM feeding_records

        WHERE pet_id = $1
          AND fed_at >= $2::date
          AND fed_at < (
            $3::date +
            INTERVAL '1 day'
          )
      `, [
        petId,
        weekStart,
        weekEnd
      ])

    // ==================================================
    // 4. 攝影機活動統計
    //
    // 活動資料有兩個來源：
    // - pet_mood_records：舊流程，綁 pet_id，只算這隻寵物
    // - camera_records：即時監控現行流程。攝影機資料是共用給所有寵物的，
    //   不做帳號／寵物過濾，任何寵物的週報都能用鏡頭裡的活動。
    //   （AI 提示裡已要求不要把共用相機資料武斷歸給單一寵物）
    // ==================================================

    const ACTIVITY_CTE = `
      WITH camera_activity AS (
        SELECT mood, behavior, movement, recorded_at
        FROM pet_mood_records
        WHERE pet_id = $1
        UNION ALL
        SELECT mood, behavior, movement, recorded_at
        FROM camera_records
      )
    `

    const activityParams = [
      petId,
      weekStart,
      weekEnd
    ]

    const movementResult =
      await pool.query(`
        ${ACTIVITY_CTE}

        SELECT
          COUNT(*)::int AS samples,

          COALESCE(
            AVG(movement),
            0
          )::float AS "averageMovement",

          COALESCE(
            MAX(movement),
            0
          )::int AS "maxMovement"

        FROM camera_activity

        WHERE recorded_at >= $2::date
          AND recorded_at < (
            $3::date +
            INTERVAL '1 day'
          )
      `, activityParams)

    // ==================================================
    // 5. Mood 分布
    // ==================================================

    const moodResult =
      await pool.query(`
        ${ACTIVITY_CTE}

        SELECT
          mood,

          COUNT(*)::int AS count,

          ROUND(
            COUNT(*) * 100.0 /
            NULLIF(
              SUM(COUNT(*)) OVER (),
              0
            ),
            1
          )::float AS percentage

        FROM camera_activity

        WHERE recorded_at >= $2::date
          AND recorded_at < (
            $3::date +
            INTERVAL '1 day'
          )

        GROUP BY mood

        ORDER BY count DESC
      `, activityParams)

    // ==================================================
    // 6. Behavior 分布
    // ==================================================

    const behaviorResult =
      await pool.query(`
        ${ACTIVITY_CTE}

        SELECT
          behavior,

          COUNT(*)::int AS count,

          ROUND(
            COUNT(*) * 100.0 /
            NULLIF(
              SUM(COUNT(*)) OVER (),
              0
            ),
            1
          )::float AS percentage

        FROM camera_activity

        WHERE recorded_at >= $2::date
          AND recorded_at < (
            $3::date +
            INTERVAL '1 day'
          )
          AND behavior IS NOT NULL

        GROUP BY behavior

        ORDER BY count DESC
      `, activityParams)

    // ==================================================
    // 7. 每日活動趨勢
    //
    // 已修正 GROUP BY 錯誤
    // ==================================================

    const dailyBehaviorResult =
      await pool.query(`
        ${ACTIVITY_CTE}

        SELECT
          TO_CHAR(
            recorded_at
              AT TIME ZONE 'Asia/Taipei',
            'YYYY-MM-DD'
          ) AS date,

          COUNT(*)::int AS samples,

          ROUND(
            COALESCE(
              AVG(movement),
              0
            )::numeric,
            2
          )::float AS "averageMovement"

        FROM camera_activity

        WHERE recorded_at >= $2::date
          AND recorded_at < (
            $3::date +
            INTERVAL '1 day'
          )

        GROUP BY
          TO_CHAR(
            recorded_at
              AT TIME ZONE 'Asia/Taipei',
            'YYYY-MM-DD'
          )

        ORDER BY date ASC
      `, activityParams)

    // ==================================================
    // 7.5 如廁紀錄（如廁相機進出統計）
    //
    // 與即時監控的貓砂盆分析同一張 litter_box_visits。
    // 這資料以帳號的相機為單位、不分寵物，
    // 所以只有設定 LITTER_BOX_PET_ID 時才限定那隻寵物。
    // ==================================================

    let toiletStats = null

    try {
      const litterPetId = Number(
        process.env.LITTER_BOX_PET_ID || 0
      )

      if (!litterPetId || litterPetId === petId) {
        const litterCamera =
          process.env.LITTER_BOX_CAMERA_ID || 'cam2'

        const toiletResult = await pool.query(`
          SELECT
            to_char(date, 'YYYY-MM-DD') AS date,

            COUNT(*)::int AS visits,

            COUNT(*) FILTER (
              WHERE visit_type = 'urine'
            )::int AS urine,

            COUNT(*) FILTER (
              WHERE visit_type = 'poop'
            )::int AS poop,

            COALESCE(
              SUM(duration_seconds),
              0
            )::int AS "dwellSeconds",

            MAX(duration_seconds)::int AS "longestSeconds"

          FROM litter_box_visits

          WHERE camera_id = $1
            AND date >= $2::date
            AND date <= $3::date

          GROUP BY date

          ORDER BY date ASC
        `, [
          litterCamera,
          weekStart,
          weekEnd
        ])

        const daily = toiletResult.rows

        if (daily.length > 0) {
          toiletStats = {
            cameraId: litterCamera,

            totalVisits: daily.reduce(
              (sum, d) => sum + d.visits,
              0
            ),

            urineCount: daily.reduce(
              (sum, d) => sum + d.urine,
              0
            ),

            poopCount: daily.reduce(
              (sum, d) => sum + d.poop,
              0
            ),

            totalDwellSeconds: daily.reduce(
              (sum, d) => sum + d.dwellSeconds,
              0
            ),

            longestVisitSeconds: Math.max(
              ...daily.map(
                d => d.longestSeconds || 0
              )
            ),

            daysWithVisits: daily.length,

            daily
          }
        }
      }
    } catch (toiletErr) {
      console.warn(
        '⚠️ 如廁紀錄讀取失敗，略過：',
        toiletErr.message
      )
    }

    // ==================================================
    // 8. 健康紀錄
    // ==================================================

    const healthResult =
      await pool.query(`
        SELECT
          type,
          title,
          description,
          to_char(date, 'YYYY-MM-DD') AS date,
          next_date AS "nextDate",
          clinic,
          cost,
          source,
          severity,
          diet_relevant AS "dietRelevant",
          diet_info AS "dietInfo",
          to_char(diet_until, 'YYYY-MM-DD') AS "dietUntil"

        FROM health_records

        WHERE pet_id = $1
          AND (
            date BETWEEN
              $2::date
              AND $3::date

            -- 上週發生、但飲食注意期延續到本週的事件
            OR (
              diet_relevant = TRUE
              AND diet_until >= $2::date
              AND date <= $3::date
            )
          )

        ORDER BY date ASC, id ASC
      `, [
        petId,
        weekStart,
        weekEnd
      ])

    // ==================================================
    // 9. 健康諮詢
    // ==================================================

    const consultResult =
      await pool.query(`
        SELECT
          role,
          content,
          severity,
          created_at AS "createdAt"

        FROM health_consultations

        WHERE pet_id = $1
          AND created_at >= $2::date
          AND created_at < (
            $3::date +
            INTERVAL '1 day'
          )

        ORDER BY created_at ASC
      `, [
        petId,
        weekStart,
        weekEnd
      ])

    // ==================================================
    // 10. 通知
    // ==================================================

    let notificationRows = []

    try {
      const notificationResult =
        await pool.query(`
          SELECT
            type,
            title,
            message,
            severity,
            event_at AS "eventAt"

          FROM notifications

          WHERE (
            -- 綁在這隻寵物的通知
            pet_id = $1

            -- 攝影機等以帳號為單位的通知（pet_id 是 NULL）
            OR (
              pet_id IS NULL
              AND user_id = $2
            )
          )
            AND type <> 'weekly_report_ready'
            AND created_at >= $3::date
            AND created_at < (
              $4::date +
              INTERVAL '1 day'
            )

          ORDER BY created_at ASC
        `, [
          petId,
          pet.owner_id,
          weekStart,
          weekEnd
        ])

      notificationRows =
        notificationResult.rows
    } catch (notificationErr) {
      console.warn(
        '⚠️ notifications 讀取失敗，略過：',
        notificationErr.message
      )

      notificationRows = []
    }

    // ==================================================
    // 11. 支出
    // ==================================================

    let expenseRows = []

    try {
      const expenseResult =
        await pool.query(`
          SELECT
            category,
            title,
            amount,
            date,
            notes

          FROM expenses

          WHERE pet_id = $1
            AND date BETWEEN
              $2::date
              AND $3::date

          ORDER BY date ASC
        `, [
          petId,
          weekStart,
          weekEnd
        ])

      expenseRows =
        expenseResult.rows
    } catch (expenseErr) {
      console.warn(
        '⚠️ expenses 讀取失敗，略過：',
        expenseErr.message
      )

      expenseRows = []
    }

    const totalExpense =
      expenseRows.reduce(
        (sum, item) =>
          sum +
          Number(item.amount || 0),
        0
      )

    // ==================================================
    // 11.5 飲食與健康整合
    //
    // - dietHealthEvents：與飲食有關的健康事件（含 AI 諮詢記錄）
    // - feedingConflicts：事件之後、注意期內，餵了 AI 建議避免的食物
    // - dietAlerts：依餵食紀錄分析的飲食提醒（與飲食管理頁面同一套邏輯）
    // ==================================================

    let dietHealthEvents = []
    let feedingConflicts = []

    let dietAlerts = {
      basis: null,
      alerts: []
    }

    try {
      const events =
        await getDietEventsInRange(
          petId,
          weekStart,
          weekEnd
        )

      dietHealthEvents =
        events.map(e => ({
          title: e.title,
          type: e.type,
          date: e.date_str,
          severity: e.severity,
          source: e.source,

          // 飲食注意期的最後一天
          dietUntil: e.diet_until_str,

          symptoms:
            e.diet_info?.symptoms || [],

          dietNotes:
            e.diet_info?.dietNotes || '',

          avoidFoods:
            e.diet_info?.avoidFoods || [],

          dietAdvice:
            e.diet_info?.dietAdvice || []
        }))

      feedingConflicts =
        await findFeedingConflicts(
          petId,
          weekStart,
          weekEnd,
          events
        )

      const insight =
        await getDietAlerts(
          petId,
          {
            startDate: weekStart,
            endDate: weekEnd
          }
        )

      if (insight) {
        const b = insight.basis

        dietAlerts = {
          basis: {
            records: b.records,
            loggedDays: b.loggedDays,
            excludedSuspiciousRecords:
              b.excluded,
            enoughDataToAnalyze:
              b.enough,
            avgDailyKcal:
              b.avgDailyKcal,
            macroEnergyShare:
              b.macroShare,
            topFoods:
              b.topFoods,
            skipped:
              b.skipped
          },

          alerts:
            insight.alerts.map(a => ({
              id: a.id,
              level: a.level,
              title: a.title,
              message: a.message
            }))
        }
      }
    } catch (dietErr) {
      console.warn(
        '⚠️ 飲食與健康整合資料讀取失敗，略過：',
        dietErr.message
      )
    }

    // ==================================================
    // 12. 整理資料
    // ==================================================

    const weeklyData = {
      period: {
        weekStart,
        weekEnd
      },

      pet: {
        id: pet.id,
        name: pet.name,
        species: pet.species,
        breed: pet.breed,
        gender: pet.gender,
        birthDate: pet.birth_date,
        weight: pet.weight,
        notes: pet.notes
      },

      feeding: {
        summary:
          feedingSummaryResult.rows[0],

        records:
          feedingResult.rows
      },

      cameraBehavior: {
        samples:
          movementResult.rows[0]
            ?.samples || 0,

        averageMovement:
          movementResult.rows[0]
            ?.averageMovement || 0,

        maxMovement:
          movementResult.rows[0]
            ?.maxMovement || 0,

        moodDistribution:
          moodResult.rows,

        behaviorDistribution:
          behaviorResult.rows,

        dailyTrend:
          dailyBehaviorResult.rows
      },

      // 如廁相機的進出統計（無資料時為 null）
      toilet:
        toiletStats,

      healthRecords:
        healthResult.rows,

      consultations:
        consultResult.rows.map(
          item => ({
            role: item.role,
            severity: item.severity,
            createdAt:
              item.createdAt,

            content:
              item.content?.length > 350
                ? `${item.content.slice(
                    0,
                    350
                  )}...`
                : item.content
          })
        ),

      notifications:
        notificationRows,

      expenses: {
        total: totalExpense,
        records: expenseRows
      },

      // 健康事件與飲食的整合資料
      dietHealth: {
        events:
          dietHealthEvents,

        feedingConflicts
      },

      // 依餵食紀錄分析的飲食提醒
      dietAlerts
    }

    // ==================================================
    // 13. AI Prompt
    // ==================================================

    const prompt = `
請根據以下 PawCare 一週資料，
產生一份繁體中文寵物健康週報。

你的工作不是單純重複數字，
而是整理、分析與找出需要追蹤的地方。

【分析原則】

1. 不要只抄數字。

例如不要只寫：
「平靜 40%、休息 30%。」

可以寫：
「本週攝影機紀錄主要集中在平靜與休息類型，
整體以較靜態的活動為主。」

2. 可以交叉分析：
- 飲食紀錄
- 攝影機行為
- 活動量
- 每日活動趨勢
- 如廁紀錄（進出次數與停留時間）
- 健康紀錄
- 健康諮詢
- 攝影機通知
- 寵物基本資料

但不要把相關性直接當成因果。

3. 攝影機的 mood / behavior
只是依姿態與活動量推測。

不要把它寫成真正心理狀態
或醫療診斷。

例如不要寫：
「牠很焦慮。」

可以寫：
「攝影機較常辨識為觀察類型的活動狀態。」

4. 資料不足時要明確說明。

例如只有 2 筆餵食紀錄，
不能寫：
「本週只吃兩餐。」

應寫：
「本週系統共有 2 筆餵食紀錄，
目前資料不足以代表完整一週飲食。」

5. 如果食物紀錄中
出現明顯不適合寵物食用的內容，
可以提醒主人確認紀錄。

不要自行計算致死量、
不要直接判定已經中毒。

若確實可能攝入有害食物，
可以建議聯繫獸醫。

6. 如果體重資料看起來可疑，
只需提醒：
「建議確認體重數值與單位。」

不要自行引用正常體重範圍。

7. 不要因單一資料點
就做重大健康判斷。

8. 如果沒有過去週期比較資料，
不要寫：
- 比平常低
- 明顯下降
- 比上週高

只能描述本週資料本身。

9. dietHealth.events 是健康諮詢 AI 或飼主記錄下來、
與飲食有關的健康事件。

- 有事件時，必須在「健康與諮詢分析」說明事件
  與飲食注意事項，並在「飲食分析」交叉說明。
- dietUntil 是飲食注意期的最後一天。
  若早於本週開始，只需簡短帶過。
- dietHealth.feedingConflicts 是本週餵食紀錄中，
  事件之後、注意期內，與建議避免的食物相符的項目。
  有的話要明確提醒飼主確認，
  但只能用建議語氣，
  不要斷定是這些食物造成不適。
- 沒有事件時，不要憑空寫飲食注意事項。

10. dietAlerts 是系統依餵食紀錄整理的飲食提醒。

- 用「提醒／建議」語氣整合進飲食分析，
  不要寫成診斷。
- level 為 info 的只需簡短帶過。
- id 為 data_quality 或 weight_check 時，
  請提醒飼主確認份量、單位或體重。
- dietAlerts.basis.enoughDataToAnalyze 為 false
  或 alerts 為空時，
  不要編造飲食異常。

11. toilet 是如廁相機記錄的進出統計。

- 相機只看得到進出如廁區域，
  urine / poop 只是依停留時間推估，
  不要當成確定是尿尿或排便。
- 如廁次數與時間可以當作活動量與作息的参考，
  但相機是所有寵物共用的，
  不一定是這隻寵物造成的，
  描述時不要武斷歸給這隻寵物。
- toilet 為 null 時，
  表示本週沒有如廁紀錄，
  不要憑空寫。

12. 攝影機行為資料（cameraBehavior）可能來自
    舊的 pet_mood_records 或新的 camera_records，
    兩者都已彙整在同一份統計裡，
    不需要在週報裡提到來源差異。
    camera_records 是鏡頭範圍內所有寵物共同活動的統計，
    描述時以「鏡頭中的活動」這種整體視角呈現。

【週報格式】

## 本週總覽

用 2～3 句話整理本週最重要的狀況。

## 🍽️ 飲食分析

簡短整理：
- 餵食紀錄數量
- 主要食物
- 重要營養資訊
- 是否有需要確認的內容
- dietAlerts 中值得提醒的項目
- 餵食紀錄是否與健康事件建議避免的食物相符

## 🐾 活動與行為分析

簡短整理：
- 主要推測狀態
- 主要行為
- 活動量
- 每日趨勢

如廁紀錄也可以當作活動量與作息的参考。
兩邊都沒有資料時才寫一句「本週沒有相關紀錄」。

## 🚻 如廁狀態

簡短整理：
- 進出如廁區域的次數與出現的日期分佈
- 推估的尿尿／排便次數
- 總停留時間與最長一次
- 與同週提到如廁、尿尿、排便的健康紀錄或諮詢交叉觀察

若沒有：
「本週沒有如廁紀錄。」

## 🩺 健康與諮詢分析

簡短整理本週：
- 健康紀錄
- 健康諮詢
- 飼主後續回報
- 與飲食有關的健康事件與飲食注意事項

## 📷 攝影機觀察

只整理重要的攝影機提醒。

若沒有：
「本週沒有相關攝影機提醒紀錄。」

未出現在鏡頭
不代表離家或健康異常。

## 💰 本週照護支出

簡短整理支出總額與主要類型。

若沒有：
「本週無照護支出紀錄。」

## 🔎 本週值得注意

最多列 3 項。

如果沒有足夠資料：
「本週目前沒有明顯需要特別注意的趨勢。」

## ✅ 下週追蹤建議

列 3～4 項具體建議。

【篇幅限制】

非常重要：

整份週報控制在約 600～800 字。

每個區塊只寫最重要的內容。

不要重複相同資訊。

不要每個數字都列出來。

無資料的區塊只需一句話。

【輸出格式】

請使用標準 Markdown。

標題：
## 標題

粗體：
**文字**

條列：
- 項目

編號：
1. 項目

不要：
- 在 # 前加入反斜線
- 在 * 前加入反斜線
- 在 - 前加入反斜線
- 輸出 HTML
- 輸出程式碼區塊
- 輸出思考過程

【PawCare 一週資料】

${JSON.stringify(
  weeklyData,
  null,
  2
)}
`

    // ==================================================
    // 14. 呼叫 Groq
    //
    // OTPM 上限 1000
    // 所以 max_completion_tokens 設 850
    // ==================================================

    const completion =
      await groq.chat.completions.create({
        model:
          process.env
            .GROQ_WEEKLY_MODEL ||
          'qwen/qwen3.8-27b',

        messages: [
          {
            role: 'user',
            content: `
你是 PawCare 寵物健康照護助手。

請只輸出給飼主看的
繁體中文健康週報。

不要輸出：
- 思考過程
- 推理過程
- 英文分析
- 系統提示

請保持精簡，
全文約 500～700 字。

${prompt}
`
          }
        ],

        temperature: 0.5,
        top_p: 0.8,

        reasoning_effort: 'none',
        reasoning_format: 'hidden',

        // ⚠️ Groq OTPM 目前上限 1000
        max_completion_tokens: 850
      })

    const choice =
      completion.choices?.[0]

    const report =
      choice?.message?.content?.trim()

    console.log(
      '🤖 Groq 週報結果：',
      {
        model:
          completion.model,

        finishReason:
          choice?.finish_reason,

        contentLength:
          report?.length || 0,

        promptTokens:
          completion.usage
            ?.prompt_tokens,

        completionTokens:
          completion.usage
            ?.completion_tokens
      }
    )

    if (!report) {
      console.error(
        'Groq 沒有產生內容：',
        {
          finishReason:
            choice?.finish_reason,

          usage:
            completion.usage
        }
      )

      throw new Error(
        'AI 沒有回傳週報內容'
      )
    }

    // ==================================================
    // 15. 檢查這一週是否已有週報
    // ==================================================

    const existing =
      await pool.query(`
        SELECT id

        FROM weekly_reports

        WHERE pet_id = $1
          AND week_start = $2::date
          AND week_end = $3::date

        LIMIT 1
      `, [
        petId,
        weekStart,
        weekEnd
      ])

    let savedReport

    // ==================================================
    // 16. 同一週存在 → 更新
    // ==================================================

    if (
      existing.rows.length > 0
    ) {
      const updated =
        await pool.query(`
          UPDATE weekly_reports

          SET
            report = $1,
            updated_at = NOW()

          WHERE id = $2

          RETURNING *
        `, [
          report,
          existing.rows[0].id
        ])

      savedReport =
        updated.rows[0]
    }

    // ==================================================
    // 17. 不同週 → 新增
    // ==================================================

    else {
      const inserted =
        await pool.query(`
          INSERT INTO weekly_reports
          (
            pet_id,
            week_start,
            week_end,
            report
          )

          VALUES
          (
            $1,
            $2::date,
            $3::date,
            $4
          )

          RETURNING *
        `, [
          petId,
          weekStart,
          weekEnd,
          report
        ])

      savedReport =
        inserted.rows[0]
    }

    // ==================================================
    // 17.5 通知飼主週報已完成
    // ==================================================

    try {
      await createNotification({
        petId,

        type:
          'weekly_report_ready',

        title:
          `${weekStart} ~ ${weekEnd} 週報已完成`,

        message:
          '本週的健康與飲食週報已經產生，點進健康週報查看完整內容。',

        severity:
          'info',

        metadata: {
          weekStart,
          weekEnd,
          reportId:
            savedReport.id
        }
      })
    } catch (notifyErr) {
      console.warn(
        '⚠️ 週報通知建立失敗，略過：',
        notifyErr.message
      )
    }

    // ==================================================
    // 18. 回傳前端
    // ==================================================

    res.json({
      success: true,

      data: {
        report,

        weekStart,
        weekEnd,

        reportId:
          savedReport.id,

        updatedAt:
          savedReport.updated_at,

        createdAt:
          savedReport.created_at
      }
    })
  } catch (err) {
    console.error(
      'Groq weekly report error:',
      err
    )

    // Groq rate limit
    if (err.status === 429) {
      return res.status(429).json({
        success: false,
        error:
          'AI 目前生成額度已達限制，請稍後再試'
      })
    }

    res.status(500).json({
      success: false,
      error:
        'AI 週報生成失敗'
    })
  }
})

// ======================================================
// 歷史週報
// GET /api/ai/weekly-report/:petId
// ======================================================

router.get(
  '/weekly-report/:petId',
  async (req, res) => {
    const petId =
      Number(req.params.petId)

    if (!petId) {
      return res.status(400).json({
        success: false,
        error: 'petId 格式錯誤'
      })
    }

    try {
      console.log(
        '📚 讀取歷史週報 petId:',
        petId
      )

      const result =
        await pool.query(`
          SELECT
            id,
            pet_id,
            week_start,
            week_end,
            report,
            created_at,
            updated_at

          FROM weekly_reports

          WHERE pet_id = $1
            AND pet_id IN (
              SELECT id
              FROM pets
              WHERE owner_id = $2
            )

          ORDER BY
            week_start DESC,
            created_at DESC
        `, [petId, req.userId])

      console.log(
        '📚 找到歷史週報：',
        result.rows.length,
        '份'
      )

      res.json({
        success: true,
        data: result.rows
      })
    } catch (err) {
      console.error(
        '❌ 歷史週報讀取失敗：',
        err
      )

      res.status(500).json({
        success: false,
        error:
          '歷史週報讀取失敗'
      })
    }
  }
)

module.exports = router