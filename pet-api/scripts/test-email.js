// ======================================================
// Resend Email 通知測試腳本
//
// 用法：
//   node scripts/test-email.js your-email@example.com
//   node scripts/test-email.js            （讀 TEST_EMAIL 或資料庫第一位使用者）
//
// 只會寄一封測試信，不會寫入 notifications 或 notification_deliveries。
// ======================================================

require('dotenv').config()

const pool = require('../src/db')
const {
  sendNotificationEmail,
  isEmailConfigured
} = require('../src/services/channels/email')

async function resolveTargetEmail() {
  const cliArg = process.argv[2]
  if (cliArg && cliArg.includes('@')) {
    return { email: cliArg.trim(), userName: '測試飼主' }
  }

  if (process.env.TEST_EMAIL) {
    return { email: process.env.TEST_EMAIL.trim(), userName: '測試飼主' }
  }

  if (process.env.DATABASE_URL) {
    try {
      const result = await pool.query(
        'SELECT name, email FROM users ORDER BY id ASC LIMIT 1'
      )
      if (result.rows.length > 0) {
        return { email: result.rows[0].email, userName: result.rows[0].name }
      }
    } catch (err) {
      console.warn('⚠️ 讀取資料庫使用者失敗：', err.message)
    }
  }

  return null
}

async function main() {
  console.log('檢查環境變數...')
  console.log('- RESEND_API_KEY :', process.env.RESEND_API_KEY ? '已設定' : '❌ 未設定')
  console.log('- RESEND_FROM    :', process.env.RESEND_FROM || '❌ 未設定')
  console.log('- APP_URL        :', process.env.APP_URL || '(未設定，信件不顯示按鈕)')

  if (!isEmailConfigured()) {
    console.error('\n❌ Email 尚未設定完成，請先補 RESEND_API_KEY 與 RESEND_FROM。')
    await pool.end().catch(() => {})
    process.exit(1)
  }

  const target = await resolveTargetEmail()
  if (!target) {
    console.error('❌ 請提供測試收件信箱：node scripts/test-email.js you@example.com')
    await pool.end().catch(() => {})
    process.exit(1)
  }

  console.log(`\n準備寄送測試信至：${target.email} ...`)

  const result = await sendNotificationEmail({
    to: target.email,
    userName: target.userName,
    petName: '咪醬',
    type: 'health_alert',
    title: '通知測試：Email 通道正常',
    message:
      '這是一封測試信。看到這封信代表 PawCare 的 Email 通知已經成功串接，之後健康提醒、週報與飲食提醒都會寄到這個信箱。',
    severity: 'info',
    createdAt: new Date().toISOString()
  })

  if (result.success) {
    console.log('✅ 測試信寄送成功！Resend Message ID:', result.id)
    await pool.end().catch(() => {})
    process.exit(0)
  }

  console.error('❌ 測試信寄送失敗：', result.error)
  await pool.end().catch(() => {})
  process.exit(1)
}

main().catch(async err => {
  console.error('執行測試腳本發生錯誤：', err)
  await pool.end().catch(() => {})
  process.exit(1)
})
