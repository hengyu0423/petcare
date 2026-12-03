// ======================================================
// 測試 OpenRouter 視覺模型（直接印出原始回應，方便排查）
//
// 用法：
//   node scripts/test-openrouter-vision.js <圖片路徑>
// 例：
//   node scripts/test-openrouter-vision.js ./test-food.jpg
// ======================================================

require('dotenv').config()

const fs = require('fs')
const path = require('path')

const MODEL =
  process.env.OPENROUTER_VISION_MODEL ||
  'nvidia/nemotron-3.5-super-vl:free'

function guessMime(file) {
  const ext = path.extname(file).toLowerCase()

  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'

  return 'image/jpeg'
}

async function main() {
  const file = process.argv[2]

  if (!file) {
    console.error('用法：node scripts/test-openrouter-vision.js <圖片路徑>')
    process.exit(1)
  }

  if (!fs.existsSync(file)) {
    console.error('找不到圖片：', file)
    process.exit(1)
  }

  const apiKey = process.env.OPENROUTER_API_KEY

  if (!apiKey) {
    console.error('缺少 OPENROUTER_API_KEY（請設定在 pet-api/.env）')
    process.exit(1)
  }

  const buffer = fs.readFileSync(file)
  const dataUrl = `data:${guessMime(file)};base64,${buffer.toString('base64')}`

  const body = {
    model: MODEL,
    max_tokens: 800,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: '請辨識圖片中的主要食物，只回答食物名稱，不要解釋，不要輸出 JSON。'
          },
          {
            type: 'image_url',
            image_url: { url: dataUrl }
          }
        ]
      }
    ]
  }

  console.log('模型：', MODEL)
  console.log('圖片：', file, `(${buffer.length} bytes)`)
  console.log('--- 原始回應 ---')

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer':
        process.env.OPENROUTER_SITE_URL || 'http://localhost:3000',
      'X-Title': process.env.OPENROUTER_APP_NAME || 'PawCare'
    },
    body: JSON.stringify(body)
  })

  console.log('HTTP', response.status)

  const text = await response.text()

  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2))
  } catch {
    console.log(text)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
