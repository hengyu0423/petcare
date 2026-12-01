// ======================================================
// 通知服務
//
// 集中處理：
//   1. 依飼主的通知偏好（站內 / Email），決定要不要建立與派送通知
//   2. 同一隻寵物、同一種類型的通知在時間窗內合併，避免洗版
//   3. Email 派送（dispatchNotification）＋ notification_deliveries 紀錄
//   4. 過期清理：相機動態只留 RETENTION_DAYS 天，
//      健康提醒／週報／餵食提醒不設到期，不會被自動刪除
//
// 偏好格式（存在 users.notification_preferences）：
//   {
//     "health_alert": { "inApp": true, "email": true },
//     "camera_missing": { "inApp": true, "email": false },
//     ...
//   }
// 舊格式 { "health_alert": true / false } 會自動轉換：
//   true  -> 站內開，Email 用該類型的預設值
//   false -> 站內、Email 都關
// ======================================================

const pool = require('../db')
const { sendNotificationEmail } = require('./channels/email')

// ------------------------------------------------------
// 通知類型與預設偏好
// ------------------------------------------------------

const NOTIFICATION_TYPES = [
  'camera_missing',
  'camera_reappeared',
  'health_alert',
  'weekly_report_ready',
  'feeding_reminder'
]

const DEFAULT_CHANNEL_PREF = { inApp: true, email: true }

// 相機動態預設不寄 Email：事件多、多半只是角度或光線造成，
// 使用者要的話可以自己在通知設定打開。
const TYPE_DEFAULT_CHANNELS = {
  camera_missing: { inApp: true, email: false },
  camera_reappeared: { inApp: true, email: false },
  health_alert: { inApp: true, email: true },
  weekly_report_ready: { inApp: true, email: true },
  feeding_reminder: { inApp: true, email: true }
}

const DEFAULT_PREFS = NOTIFICATION_TYPES.reduce((acc, type) => {
  acc[type] = { ...getTypeDefault(type) }
  return acc
}, {})

function getTypeDefault(type) {
  return TYPE_DEFAULT_CHANNELS[type] || DEFAULT_CHANNEL_PREF
}

// 每種類型的防洗版時間窗（小時）：
// 同一隻寵物、同一種類型，在這段時間內只保留一筆通知（用最新內容覆蓋、重新標成未讀）。
const DEDUP_HOURS = {
  camera_missing: 1,
  camera_reappeared: 1,
  health_alert: 24,
  weekly_report_ready: 24 * 6, // 不到一週內重新產生同一份週報，不重複通知
  feeding_reminder: 24
}

// 相機動態只保留 30 天；健康／週報／餵食提醒不設到期。
const RETENTION_DAYS = {
  camera_missing: 30,
  camera_reappeared: 30
}

const CAMERA_TYPES = Object.keys(RETENTION_DAYS)

const CAMERA_RETENTION_DAYS = CAMERA_TYPES.length
  ? Math.max(...Object.values(RETENTION_DAYS))
  : 0

// Email 去重只針對「真正寄出」的紀錄，跟站內通知的去重分開，
// 這樣即使使用者只開 Email、不開站內，也仍然有防洗版。
const HIGH_SEVERITY = new Set(['emergency', 'important'])

function isHighSeverity(severity) {
  return HIGH_SEVERITY.has(String(severity || '').toLowerCase())
}

// 同一個使用者最多每 15 分鐘做一次清理，避免每次建立通知都跑一次 DELETE。
const PRUNE_INTERVAL_MS = 15 * 60 * 1000
const lastPruneAt = new Map()

// ------------------------------------------------------
// 清理過期通知（只清 RETENTION_DAYS 裡有列出的類型）
// ------------------------------------------------------

async function pruneOldNotifications(userId) {
  const rules = Object.entries(RETENTION_DAYS)
  if (rules.length === 0) return 0

  const result = await pool.query(
    `
    DELETE FROM notifications n
    WHERE n.user_id = $1
      AND EXISTS (
        SELECT 1
        FROM unnest($2::text[], $3::int[]) AS rule(type, days)
        WHERE rule.type = n.type
          AND n.created_at < NOW() - make_interval(days => rule.days)
      )
    RETURNING n.id
    `,
    [userId, rules.map(([type]) => type), rules.map(([, days]) => days)]
  )

  return result.rowCount
}

function schedulePrune(userId) {
  if (!userId) return

  const now = Date.now()
  if ((lastPruneAt.get(userId) || 0) > now - PRUNE_INTERVAL_MS) return

  lastPruneAt.set(userId, now)

  pruneOldNotifications(userId).catch(err => {
    console.error('清理過期通知失敗：', err)
  })
}

// ------------------------------------------------------
// 通知偏好（向下相容舊格式）
// ------------------------------------------------------

function normalizeTypePreference(rawValue, type) {
  const fallback = getTypeDefault(type)

  if (rawValue === false) {
    return { inApp: false, email: false }
  }

  if (rawValue === true) {
    // 舊格式只有「開 / 關站內」，Email 交给該類型的預設值
    return { inApp: true, email: fallback.email !== false }
  }

  if (rawValue && typeof rawValue === 'object') {
    return {
      inApp: rawValue.inApp === undefined ? fallback.inApp : Boolean(rawValue.inApp),
      email: rawValue.email === undefined ? fallback.email : Boolean(rawValue.email)
    }
  }

  return { ...fallback }
}

function sanitizePreferences(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const prefs = {}

  for (const type of NOTIFICATION_TYPES) {
    prefs[type] = normalizeTypePreference(src[type], type)
  }

  return prefs
}

async function getPreferences(userId) {
  const result = await pool.query(
    'SELECT notification_preferences FROM users WHERE id = $1',
    [userId]
  )

  return sanitizePreferences(result.rows[0]?.notification_preferences)
}

async function savePreferences(userId, raw) {
  const prefs = sanitizePreferences(raw)

  await pool.query(
    'UPDATE users SET notification_preferences = $2::jsonb WHERE id = $1',
    [userId, JSON.stringify(prefs)]
  )

  return prefs
}

// ------------------------------------------------------
// SSE 即時推播（保留介面，路由已停用）
// ------------------------------------------------------

const subscribers = new Map()

function subscribe(userId, res) {
  if (!subscribers.has(userId)) subscribers.set(userId, new Set())
  subscribers.get(userId).add(res)
}

function unsubscribe(userId, res) {
  subscribers.get(userId)?.delete(res)
}

function broadcast(userId, notification) {
  const set = subscribers.get(userId)
  if (!set || set.size === 0) return

  const payload = `event: notification\ndata: ${JSON.stringify(notification)}\n\n`

  for (const res of set) {
    try {
      res.write(payload)
    } catch {
      set.delete(res)
    }
  }
}

// ------------------------------------------------------
// Email 去重與派送紀錄
// ------------------------------------------------------

function buildDedupKey({ type, petId, cameraId }) {
  return [type, petId || '', cameraId || ''].join(':')
}

async function hasRecentEmailDelivery({ userId, dedupKey, hours }) {
  if (!userId || !dedupKey) return false

  try {
    const result = await pool.query(
      `
      SELECT 1
      FROM notification_deliveries
      WHERE user_id = $1
        AND channel = 'email'
        AND dedup_key = $2
        AND status = 'sent'
        AND created_at >= NOW() - ($3 || ' hours')::interval
      LIMIT 1
      `,
      [userId, dedupKey, hours]
    )

    return result.rows.length > 0
  } catch (err) {
    // 例如舊版資料庫還沒有 notification_deliveries，就當作沒有寄過，不擋通知。
    console.warn('⚠️ 檢查 Email 去重失敗（視為未寄過）：', err.message)
    return false
  }
}

async function recordDelivery({
  notificationId,
  userId,
  channel,
  recipient,
  dedupKey,
  status,
  providerId = null,
  error = null
}) {
  try {
    await pool.query(
      `
      INSERT INTO notification_deliveries
        (notification_id, user_id, channel, recipient, dedup_key, status, provider_id, error, sent_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        notificationId || null,
        userId || null,
        channel,
        recipient,
        dedupKey || null,
        status,
        providerId,
        error,
        status === 'sent' ? new Date().toISOString() : null
      ]
    )
  } catch (dbErr) {
    console.warn('⚠️ 寫入 notification_deliveries 失敗（略過）：', dbErr.message)
  }
}

/**
 * 把一則通知派送到站外通道。
 * 任何錯誤都在這裡吃掉，不影響 main flow。
 */
async function dispatchNotification({ notification, recipients = [] }) {
  try {
    if (!notification) return { skipped: 'no_notification' }

    const seen = new Set()
    const targets = []

    for (const item of recipients) {
      const normalized = String(item?.email || '').trim().toLowerCase()
      if (!normalized || seen.has(normalized)) continue
      seen.add(normalized)
      targets.push(item)
    }

    if (targets.length === 0) return { skipped: 'no_recipients' }

    const sendOne = async target => {
      const result = await sendNotificationEmail({
        to: target.email,
        userName: target.userName,
        petName: target.petName || null,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        severity: notification.severity,
        createdAt: notification.created_at || new Date().toISOString()
      })

      await recordDelivery({
        notificationId: target.notificationId ?? null,
        userId: target.userId || null,
        channel: 'email',
        recipient: target.email,
        dedupKey: target.dedupKey || null,
        status: result.success ? 'sent' : result.skipped ? 'skipped' : 'failed',
        providerId: result.id || null,
        error: result.error || null
      })

      return result
    }

    if (targets.length === 1) {
      return { results: [await sendOne(targets[0])] }
    }

    const settled = await Promise.allSettled(targets.map(sendOne))
    return {
      results: settled.map(outcome =>
        outcome.status === 'fulfilled'
          ? outcome.value
          : { success: false, error: outcome.reason?.message || 'send failed' }
      )
    }
  } catch (err) {
    console.error('⚠️ dispatchNotification 失敗（已隔離）：', err)
    return { error: err?.message || 'dispatch_failed' }
  }
}

// ------------------------------------------------------
// 建立通知（唯一的寫入入口）
//
// 回傳：
//   { skipped: 'muted' }                    兩種通道都關了
//   { skipped: 'no_owner' }                 找不到寵物或使用者
//   { notification, deduped, emailed }      成功建立／合併
// ------------------------------------------------------

async function createNotification({
  userId,
  cameraId,
  petId,
  type,
  title,
  message,
  severity = 'info',
  metadata = {}
}) {
  const meta = metadata && typeof metadata === 'object' ? metadata : {}

  let targetUserId = userId

  if (!targetUserId && petId) {
    const petResult = await pool.query(
      'SELECT owner_id FROM pets WHERE id = $1',
      [petId]
    )
    targetUserId = petResult.rows[0]?.owner_id
  }

  // 若仍無 targetUserId（例如攝影機獨立運作），自動關聯到系統第一個使用者
  if (!targetUserId) {
    const userRes = await pool.query('SELECT id FROM users ORDER BY id ASC LIMIT 1')
    targetUserId = userRes.rows[0]?.id
  }

  if (!targetUserId) return { skipped: 'no_owner' }

  // 驗證 petId 是否在資料庫中存在；若已被刪除或不存在則設為 null，避免外鍵錯誤
  let validPetId = null
  let petName = null
  if (petId) {
    const chk = await pool.query('SELECT id, name FROM pets WHERE id = $1', [petId])
    if (chk.rows.length > 0) {
      validPetId = chk.rows[0].id
      petName = chk.rows[0].name
    }
  }

  if (cameraId && !meta.cameraId) {
    meta.cameraId = cameraId
  }

  const dedupHours = DEDUP_HOURS[type] ?? 24
  const dedupKey = buildDedupKey({
    type,
    petId: validPetId,
    cameraId: meta.cameraId || cameraId || null
  })

  // ----------------------------------------------------
  // 攝影機通知：站內照舊廣播給所有使用者；
  // Email 只寄給 main.py 指定的 userId（避免寄給不相關的人）。
  // ----------------------------------------------------
  const isCameraNotification = type.startsWith('camera_') || Boolean(cameraId)

  if (isCameraNotification) {
    const parsedUserId = Number(userId)
    const requestedUserId =
      Number.isInteger(parsedUserId) && parsedUserId > 0 ? parsedUserId : null

    const usersResult = await pool.query(
      'SELECT id, name, email, notification_preferences FROM users ORDER BY id ASC'
    )

    let lastRow = null
    let anyDeduped = false
    let anyInAppCreated = false
    const emailRecipients = []

    for (const user of usersResult.rows) {
      const prefs = sanitizePreferences(user.notification_preferences)
      const typePref = prefs[type] || getTypeDefault(type)

      if (!typePref.inApp && !typePref.email) continue

      const existing = await pool.query(
        `
        SELECT *
        FROM notifications
        WHERE user_id = $1
          AND pet_id IS NULL
          AND type = $2
          AND (metadata->>'cameraId' = $3 OR $3 IS NULL OR metadata->>'cameraId' IS NULL)
          AND created_at >= NOW() - ($4 || ' hours')::interval
        ORDER BY created_at DESC
        LIMIT 1
        `,
        [user.id, type, meta.cameraId || cameraId || null, dedupHours]
      )

      const userDeduped = existing.rows.length > 0
      if (userDeduped) anyDeduped = true

      let row = null

      if (typePref.inApp) {
        anyInAppCreated = true

        if (userDeduped) {
          const updated = await pool.query(
            `
            UPDATE notifications
            SET
              title = $2,
              message = $3,
              severity = $4,
              metadata = $5::jsonb,
              event_at = NOW(),
              is_read = FALSE,
              read_at = NULL
            WHERE id = $1
            RETURNING *
            `,
            [existing.rows[0].id, title, message, severity, JSON.stringify(meta)]
          )
          row = updated.rows[0]
        } else {
          const inserted = await pool.query(
            `
            INSERT INTO notifications
              (user_id, pet_id, type, title, message, severity, metadata)
            VALUES ($1, NULL, $2, $3, $4, $5, $6::jsonb)
            RETURNING *
            `,
            [user.id, type, title, message, severity, JSON.stringify(meta)]
          )
          row = inserted.rows[0]
        }

        broadcast(user.id, row)
        lastRow = row
        schedulePrune(user.id)
      }

      const isRequestedUser = !requestedUserId || user.id === requestedUserId
      if (!typePref.email || !user.email || !isRequestedUser) continue

      const alreadySent =
        !isHighSeverity(severity) &&
        (await hasRecentEmailDelivery({
          userId: user.id,
          dedupKey,
          hours: dedupHours
        }))

      if (alreadySent) continue

      emailRecipients.push({
        userId: user.id,
        email: user.email,
        userName: user.name,
        petName,
        notificationId: row?.id || existing.rows[0]?.id || null,
        dedupKey
      })
    }

    const dispatchPayload = lastRow || {
      id: null,
      type,
      title,
      message,
      severity,
      metadata: meta,
      created_at: new Date().toISOString()
    }

    let emailed = 0
    if (emailRecipients.length > 0) {
      const dispatched = await dispatchNotification({
        notification: dispatchPayload,
        recipients: emailRecipients
      })
      emailed = (dispatched.results || []).filter(r => r?.success).length
    }

    if (!anyInAppCreated && emailRecipients.length === 0) {
      return { skipped: 'muted' }
    }

    return { notification: lastRow, deduped: anyDeduped, emailed }
  }

  // ----------------------------------------------------
  // 單一使用者通知（健康提醒、週報、飲食提醒）
  // ----------------------------------------------------
  const userResult = await pool.query(
    'SELECT id, name, email, notification_preferences FROM users WHERE id = $1',
    [targetUserId]
  )
  const targetUser = userResult.rows[0]
  if (!targetUser) return { skipped: 'no_owner' }

  const prefs = sanitizePreferences(targetUser.notification_preferences)
  const typePref = prefs[type] || getTypeDefault(type)

  if (!typePref.inApp && !typePref.email) {
    return { skipped: 'muted' }
  }

  let existing
  if (validPetId) {
    existing = await pool.query(
      `
      SELECT *
      FROM notifications
      WHERE user_id = $1
        AND pet_id = $2
        AND type = $3
        AND created_at >= NOW() - ($4 || ' hours')::interval
      ORDER BY created_at DESC
      LIMIT 1
      `,
      [targetUserId, validPetId, type, dedupHours]
    )
  } else {
    existing = await pool.query(
      `
      SELECT *
      FROM notifications
      WHERE user_id = $1
        AND pet_id IS NULL
        AND type = $2
        AND (metadata->>'cameraId' = $3 OR $3 IS NULL OR metadata->>'cameraId' IS NULL)
        AND created_at >= NOW() - ($4 || ' hours')::interval
      ORDER BY created_at DESC
      LIMIT 1
      `,
      [targetUserId, type, meta.cameraId || cameraId || null, dedupHours]
    )
  }

  const deduped = existing.rows.length > 0
  let row = null

  if (typePref.inApp) {
    if (deduped) {
      const updated = await pool.query(
        `
        UPDATE notifications
        SET
          title = $2,
          message = $3,
          severity = $4,
          metadata = $5::jsonb,
          event_at = NOW(),
          -- 重新出現的事件要讓使用者再看到一次，所以重設為未讀
          is_read = FALSE,
          read_at = NULL
        WHERE id = $1
        RETURNING *
        `,
        [existing.rows[0].id, title, message, severity, JSON.stringify(meta)]
      )
      row = updated.rows[0]
    } else {
      const inserted = await pool.query(
        `
        INSERT INTO notifications
          (user_id, pet_id, type, title, message, severity, metadata)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
        RETURNING *
        `,
        [targetUserId, validPetId, type, title, message, severity, JSON.stringify(meta)]
      )
      row = inserted.rows[0]
    }

    broadcast(targetUserId, row)
    schedulePrune(targetUserId)
  }

  let emailed = 0

  if (typePref.email && targetUser.email) {
    const alreadySent =
      !isHighSeverity(severity) &&
      (await hasRecentEmailDelivery({
        userId: targetUserId,
        dedupKey,
        hours: dedupHours
      }))

    if (!alreadySent) {
      const dispatched = await dispatchNotification({
        notification: row || {
          id: existing.rows[0]?.id || null,
          type,
          title,
          message,
          severity,
          metadata: meta,
          created_at: new Date().toISOString()
        },
        recipients: [
          {
            userId: targetUser.id,
            email: targetUser.email,
            userName: targetUser.name,
            petName,
            notificationId: row?.id || existing.rows[0]?.id || null,
            dedupKey
          }
        ]
      })

      emailed = (dispatched.results || []).filter(r => r?.success).length
    }
  }

  // 只開 Email、關站內：仍然算成功（不是 muted）
  if (!typePref.inApp) {
    return { notification: null, deduped, emailed, emailOnly: true }
  }

  return { notification: row, deduped, emailed }
}

module.exports = {
  NOTIFICATION_TYPES,
  DEFAULT_PREFS,
  CAMERA_TYPES,
  RETENTION_DAYS,
  CAMERA_RETENTION_DAYS,
  sanitizePreferences,
  getPreferences,
  savePreferences,
  createNotification,
  dispatchNotification,
  pruneOldNotifications,
  schedulePrune,
  subscribe,
  unsubscribe,
  broadcast
}
