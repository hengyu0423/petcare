// ======================================================
// Email 通知通道（Resend）
//
// 環境變數：
//   RESEND_API_KEY   Resend API 金鑰
//   RESEND_FROM      已驗證網域的寄件者，例如 PawCare <noreply@petcarer.me>
//   APP_URL          前端網址，用來產生信件裡的「查看詳情」連結
//   APP_TIMEZONE     選填，預設 Asia/Taipei
//
// 設計重點：
//   1. resend 套件用「延後載入」，就算忘記 npm install，
//      也不會讓整個 API 在啟動時掛掉，只會略過寄信。
//   2. 這裡的函式永遠不丟例外，呼叫端（dispatchNotification）
//      不需要再包 try/catch。
// ======================================================

const EMAIL_CHANNEL = 'email'

// 實際資料庫使用的 severity 是 info / warning / important，
// 另外保留 emergency / urgent 以相容未來的來源。
const SEVERITY_META = {
  emergency: {
    label: '緊急警報',
    badgeBg: '#FEE2E2',
    badgeText: '#991B1B',
    accent: '#DC2626',
    subjectPrefix: '[PawCare 緊急]'
  },
  important: {
    label: '重要提醒',
    badgeBg: '#FEE2E2',
    badgeText: '#991B1B',
    accent: '#DC2626',
    subjectPrefix: '[PawCare 重要]'
  },
  urgent: {
    label: '重要提醒',
    badgeBg: '#FEF3C7',
    badgeText: '#92400E',
    accent: '#D97706',
    subjectPrefix: '[PawCare 提醒]'
  },
  warning: {
    label: '需要注意',
    badgeBg: '#FEF3C7',
    badgeText: '#92400E',
    accent: '#D97706',
    subjectPrefix: '[PawCare 提醒]'
  },
  info: {
    label: '照護通知',
    badgeBg: '#E6F4EA',
    badgeText: '#1E4620',
    accent: '#2D6A4F',
    subjectPrefix: '[PawCare]'
  }
}

// 點擊信件按鈕時要去的頁面（對應 App.jsx 的路由）
const TYPE_LINKS = {
  camera_missing: '/pet-cam',
  camera_reappeared: '/pet-cam',
  health_alert: '/diet',
  feeding_reminder: '/diet',
  weekly_report_ready: '/weekly-report'
}

let cachedClient = null
let cachedApiKey = null
let ResendClass = null
let resendLoadFailed = false

function getResendClient() {
  const apiKey = process.env.RESEND_API_KEY
  if (!apiKey) return null

  if (cachedClient && cachedApiKey === apiKey) return cachedClient

  if (!ResendClass && !resendLoadFailed) {
    try {
      // eslint-disable-next-line global-require
      ResendClass = require('resend').Resend
    } catch (err) {
      resendLoadFailed = true
      console.warn('⚠️ 找不到 resend 套件，Email 通知將被略過：', err.message)
    }
  }

  if (!ResendClass) return null

  cachedClient = new ResendClass(apiKey)
  cachedApiKey = apiKey
  return cachedClient
}

function getFromAddress() {
  return String(process.env.RESEND_FROM || '').trim()
}

function isEmailConfigured() {
  return Boolean(process.env.RESEND_API_KEY && getFromAddress() && getResendClient())
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// 標題是使用者／AI 產生，避免換行造成 header injection
function cleanSubject(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
}

function formatTaipeiTime(dateInput) {
  try {
    const date = dateInput ? new Date(dateInput) : new Date()
    if (Number.isNaN(date.getTime())) throw new Error('invalid date')

    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: process.env.APP_TIMEZONE || 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).format(date)
  } catch {
    return new Date().toISOString()
  }
}

function buildAppLink(type) {
  const base = String(process.env.APP_URL || '').replace(/\/+$/, '')
  if (!base) return ''

  const path = TYPE_LINKS[type]
  return path ? `${base}${path}` : base
}

function buildEmailContent({
  userName,
  petName,
  type,
  title,
  message,
  severity = 'info',
  createdAt
}) {
  const meta = SEVERITY_META[severity] || SEVERITY_META.info
  const link = buildAppLink(type)
  const petTag = petName ? `【${petName}】` : ''
  const subject = cleanSubject(`${meta.subjectPrefix} ${petTag}${title}`)
  const timeText = formatTaipeiTime(createdAt)

  const greeting = userName ? `${userName} 您好，` : '飼主您好，'
  const petLine = petName ? `寵物：${petName}\n` : ''
  const linkLine = link ? `\n查看詳情：${link}\n` : ''

  const text = [
    greeting,
    '',
    `[${meta.label}] ${title}`,
    `${petLine}時間：${timeText}`,
    '',
    message,
    linkLine,
    '— PawCare 寵物照護助手',
    '您可登入網站，從右上角鈴鐺的「通知設定」調整 Email 接收偏好。'
  ].join('\n')

  const safeGreeting = escapeHtml(greeting)
  const safeLabel = escapeHtml(meta.label)
  const safeTitle = escapeHtml(title)
  const safePetName = petName ? escapeHtml(petName) : ''
  const safeMessage = escapeHtml(message).replace(/\n/g, '<br />')
  const safeTime = escapeHtml(timeText)
  const safeLink = link ? escapeHtml(link) : ''

  const html = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${safeTitle}</title>
</head>
<body style="margin:0;padding:0;background-color:#F7F4EE;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Noto Sans TC',sans-serif;color:#1F2937;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#FFFFFF;border-radius:20px;border:1px solid #E8E1D5;overflow:hidden;">
          <tr>
            <td style="background:#1E3A2F;padding:20px 28px;">
              <span style="font-size:18px;font-weight:800;color:#F6C453;letter-spacing:0.5px;">PawCare</span>
              <span style="font-size:13px;color:#D1FAE5;margin-left:8px;">寵物照護通知</span>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <p style="margin:0 0 14px;font-size:14px;color:#4B5563;">${safeGreeting}</p>
              <div style="margin-bottom:14px;">
                <span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:${meta.badgeBg};color:${meta.badgeText};">
                  ${safeLabel}
                </span>
                ${
                  safePetName
                    ? `<span style="display:inline-block;margin-left:6px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#F3EFE6;color:#374151;">毛孩：${safePetName}</span>`
                    : ''
                }
              </div>
              <h1 style="margin:0 0 12px;font-size:20px;line-height:1.4;color:#111827;">${safeTitle}</h1>
              <div style="padding:16px 18px;background:#FAF8F4;border-left:4px solid ${meta.accent};border-radius:10px;font-size:15px;line-height:1.65;color:#1F2937;">
                ${safeMessage}
              </div>
              <p style="margin:14px 0 0;font-size:12px;color:#6B7280;">通知時間：${safeTime}</p>
              ${
                safeLink
                  ? `<div style="margin-top:24px;">
                      <a href="${safeLink}" style="display:inline-block;padding:12px 22px;background:#F6C453;color:#1E3A2F;text-decoration:none;font-weight:800;font-size:14px;border-radius:12px;">
                        前往 PawCare 查看詳情
                      </a>
                    </div>`
                  : ''
              }
            </td>
          </tr>
          <tr>
            <td style="padding:16px 28px;background:#FAF8F4;border-top:1px solid #EFECE6;font-size:12px;line-height:1.6;color:#6B7280;">
              此信件由 PawCare 系統自動發送。若要調整各類通知的 Email 接收開關，請登入網站開啟右上角鈴鐺的「通知設定」。
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`

  return { subject, html, text }
}

/**
 * 透過 Resend 發送單封通知信（永遠不丟例外）
 * @returns {Promise<{ success: boolean, skipped?: boolean, id?: string|null, error?: string }>}
 */
async function sendNotificationEmail({
  to,
  userName,
  petName,
  type,
  title,
  message,
  severity = 'info',
  createdAt
}) {
  try {
    const recipient = String(to || '').trim()
    if (!recipient) {
      return { success: false, skipped: true, error: '缺少收件人 Email' }
    }

    const resend = getResendClient()
    const from = getFromAddress()

    if (!resend || !from) {
      console.warn('⚠️ 尚未設定 RESEND_API_KEY 或 RESEND_FROM，略過 Email 發送')
      return {
        success: false,
        skipped: true,
        error: 'RESEND_API_KEY 或 RESEND_FROM 未設定'
      }
    }

    const { subject, html, text } = buildEmailContent({
      userName,
      petName,
      type,
      title,
      message,
      severity,
      createdAt
    })

    const { data, error } = await resend.emails.send({
      from,
      to: [recipient],
      subject,
      html,
      text
    })

    if (error) {
      const errMsg = error.message || JSON.stringify(error)
      console.error(`❌ Resend 寄信失敗 (${recipient})：`, errMsg)
      return { success: false, error: errMsg }
    }

    return { success: true, id: data?.id || null }
  } catch (err) {
    console.error('❌ Email 通道發生例外：', err)
    return { success: false, error: err?.message || 'Unknown email error' }
  }
}

module.exports = {
  EMAIL_CHANNEL,
  sendNotificationEmail,
  buildEmailContent,
  isEmailConfigured
}
