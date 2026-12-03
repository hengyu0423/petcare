// ======================================================
// Gemini 文字／圖片生成（帶退避重試與多層備援）
//
// 背景：gemini-x.x-flash 偶爾會回 503「high demand」，
// 之前只呼叫一個模型、失敗就吞掉，前端只好顯示「未知食物」。
// 這裡統一處理：
//   1. 429（額度用完）→ 直接換下一個模型，不浪費重試
//   2. 503/5xx/逾時 → 等一會重試一次
//   3. Gemini 全部失敗 → OpenRouter 免費視覺模型
//   4. 再不行 → Groq 視覺模型
//   5. 再不行 → 智譜 GLM-4V-Flash（有設定 key 才用）
//   6. 全部失敗 → 抛出最後一個錯誤，讓呼叫方明確回報「服務暫時忙」
// ======================================================

const { GoogleGenAI } = require('@google/genai')

// 主力模型掛掉時依序退到備援（都支援圖片辨識）
const MODELS = [
  'gemini-3.6-flash',
  'gemini-2.5-flash',
  'gemini-2.0-flash'
]

// Gemini 免費額度用完時的免費備援（OpenRouter，需 OPENROUTER_API_KEY）
// 清單可到 https://openrouter.ai/models?max_price=0&modality=text%2Bimage 更新
// 依序嘗試；若某個 ID 失效會自動跳下一個
// 可用 `node scripts/list-openrouter-vision.js` 查目前可用的「免費＋支援圖片」模型
const OPENROUTER_MODELS = [
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free'
]

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions'

// Groq 視覺模型（需 GROQ_API_KEY）
// qwen3.8-27b 是 Groq 目前推薦的多模態模型，Llama 4 當備援
const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions'
const GROQ_VISION_MODELS = (
  process.env.GROQ_VISION_MODELS ||
  [
    'qwen/qwen3.8-27b',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'meta-llama/llama-4-maverick-17b-128e-instruct'
  ].join(',')
)
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)

// 智譜 GLM-4V-Flash（需 ZHIPU_API_KEY；中國站要中國手機，海外可略過）
const ZHIPU_URL = 'https://open.bigmodel.cn/api/paas/v4/chat/completions'
const ZHIPU_MODEL = process.env.ZHIPU_VISION_MODEL || 'glm-4v-flash'

const RETRY_DELAY_MS = 1500

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function statusOf(err) {
  return Number(err?.status ?? err?.error?.code)
}

function isRetryable(err) {
  const status = statusOf(err)

  if ([429, 500, 502, 503].includes(status)) return true

  return /UNAVAILABLE|high demand|rate limit|quota|deadline|timeout/i.test(
    String(err?.message || '')
  )
}

// 把 Gemini 的 contents 轉成 OpenAI 相容訊息格式（OpenRouter / Groq / 智譜共用）
function toOpenAIMessages(contents) {
  const parts = []

  for (const item of contents || []) {
    if (item?.inlineData) {
      parts.push({
        type: 'image_url',
        image_url: {
          url: `data:${item.inlineData.mimeType};base64,${item.inlineData.data}`
        }
      })
    } else if (item?.text) {
      parts.push({ type: 'text', text: item.text })
    }
  }

  return [{ role: 'user', content: parts }]
}

// 從 OpenAI 相容回應取出文字（含 reasoning / 陣列內容的相容處理）
function extractText(choice) {
  const message = choice?.message || {}

  let text = message.content
  if (Array.isArray(text)) {
    text = text.map(part => part?.text || '').join('')
  }
  if (!text) text = message.reasoning || ''

  return String(text || '')
}

async function generateOpenRouterText(contents) {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) throw new Error('缺少 OPENROUTER_API_KEY')

  const messages = toOpenAIMessages(contents)
  let lastError = null

  for (const model of OPENROUTER_MODELS) {
    try {
      const response = await fetch(OPENROUTER_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer':
            process.env.OPENROUTER_SITE_URL || 'http://localhost:3000',
          'X-Title': process.env.OPENROUTER_APP_NAME || 'PawCare'
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: 800
        })
      })

      if (!response.ok) {
        const body = await response.text()
        const err = new Error(
          `OpenRouter ${model} ${response.status}: ${body.slice(0, 300)}`
        )
        err.status = response.status
        throw err
      }

      const json = await response.json()

      // OpenRouter 有時 HTTP 200 但內容是 error
      if (json?.error) {
        const err = new Error(
          `OpenRouter ${model} error: ${
            json.error.message || JSON.stringify(json.error).slice(0, 300)
          }`
        )
        err.status = Number(json.error.code) || response.status
        throw err
      }

      const choice = json?.choices?.[0]
      const text = extractText(choice)

      if (text.trim()) {
        return { text, model }
      }

      // 有回應但沒內容 → 把細節拋出來，方便排查
      throw new Error(
        `OpenRouter ${model} 回傳空白（finish_reason=${
          choice?.finish_reason || '?'
        }, usage=${JSON.stringify(json?.usage || {})}）：${JSON.stringify(
          json
        ).slice(0, 300)}`
      )
    } catch (err) {
      lastError = err

      console.error(
        `OpenRouter ${model} 失敗：`,
        err?.status || err?.message
      )
    }
  }

  throw lastError || new Error('OpenRouter 呼叫失敗')
}

async function generateGroqText(contents) {
  const apiKey = process.env.GROQ_API_KEY
  if (!apiKey) throw new Error('缺少 GROQ_API_KEY')

  const messages = toOpenAIMessages(contents)
  let lastError = null

  for (const model of GROQ_VISION_MODELS) {
    try {
      const response = await fetch(GROQ_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: 800
        })
      })

      if (!response.ok) {
        const body = await response.text()
        const err = new Error(
          `Groq ${model} ${response.status}: ${body.slice(0, 300)}`
        )
        err.status = response.status
        throw err
      }

      const json = await response.json()

      if (json?.error) {
        const err = new Error(
          `Groq ${model} error: ${
            json.error.message || JSON.stringify(json.error).slice(0, 300)
          }`
        )
        err.status = Number(json.error.code) || response.status
        throw err
      }

      const choice = json?.choices?.[0]
      const text = extractText(choice)

      if (text.trim()) {
        return { text, model }
      }

      throw new Error(
        `Groq ${model} 回傳空白（finish_reason=${
          choice?.finish_reason || '?'
        }）：${JSON.stringify(json).slice(0, 300)}`
      )
    } catch (err) {
      lastError = err
      console.error(`Groq ${model} 失敗：`, err?.status || err?.message)
    }
  }

  throw lastError || new Error('Groq 呼叫失敗')
}

async function generateZhipuText(contents) {
  const apiKey = process.env.ZHIPU_API_KEY
  if (!apiKey) throw new Error('缺少 ZHIPU_API_KEY')

  const messages = toOpenAIMessages(contents)

  const response = await fetch(ZHIPU_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      model: ZHIPU_MODEL,
      messages,
      max_tokens: 800
    })
  })

  if (!response.ok) {
    const body = await response.text()
    const err = new Error(
      `智譜 ${ZHIPU_MODEL} ${response.status}: ${body.slice(0, 300)}`
    )
    err.status = response.status
    throw err
  }

  const json = await response.json()

  if (json?.error) {
    const err = new Error(
      `智譜 ${ZHIPU_MODEL} error: ${
        json.error.message || JSON.stringify(json.error).slice(0, 300)
      }`
    )
    err.status = Number(json.error.code) || response.status
    throw err
  }

  const choice = json?.choices?.[0]
  const text = extractText(choice)

  if (text.trim()) {
    return { text, model: ZHIPU_MODEL }
  }

  throw new Error(
    `智譜 ${ZHIPU_MODEL} 回傳空白（finish_reason=${
      choice?.finish_reason || '?'
    }）：${JSON.stringify(json).slice(0, 300)}`
  )
}

// 依序嘗試多個備援，全部失敗才抛出最後一個錯誤
async function runFallbacks(fns, contents) {
  let lastError = null

  for (const fn of fns) {
    try {
      return await fn(contents)
    } catch (err) {
      lastError = err
      console.error('備援失敗：', err?.message)
    }
  }

  throw lastError || new Error('所有備援皆失敗')
}

// 只把「有設定 key」的備援放進清單，避免無謂的失敗 log
function fallbackProviders() {
  const list = []

  if (process.env.OPENROUTER_API_KEY) list.push(generateOpenRouterText)
  if (process.env.GROQ_API_KEY) list.push(generateGroqText)
  if (process.env.ZHIPU_API_KEY) list.push(generateZhipuText)

  return list
}

/**
 * contents: Gemini generateContent 的 contents（圖片 inlineData + 文字皆可）
 * 回傳 { text, model }；全部模型都失敗時抛出最後一個錯誤。
 */
async function generateGeminiText({ contents }) {
  // VISION_PROVIDER：
  //   auto（預設，Gemini → OpenRouter → Groq → 智譜）
  //   free（完全不用 Gemini，只用已設定的免費備援）
  //   gemini／openrouter／groq／zhipu（只用該家）
  const provider = (process.env.VISION_PROVIDER || 'auto').toLowerCase()

  // 完全不打 Gemini：適合沒額度或怕扣錢
  if (provider === 'openrouter') {
    return generateOpenRouterText(contents)
  }

  if (provider === 'groq') {
    return generateGroqText(contents)
  }

  if (provider === 'zhipu' || provider === 'glm') {
    return generateZhipuText(contents)
  }

  // 免費模式：完全不打 Gemini，只用已設定的免費備援
  if (provider === 'free') {
    return runFallbacks(fallbackProviders(), contents)
  }

  const ai = new GoogleGenAI({
    apiKey: process.env.GEMINI_API_KEY
  })

  let lastError = null

  for (const model of MODELS) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents
        })

        return {
          text: response.text || '',
          model
        }
      } catch (err) {
        lastError = err

        console.error(
          `Gemini ${model} 第 ${attempt} 次失敗：`,
          err?.status || err?.message
        )

        // 額度用完（429）就別重試同一個模型，直接換下一個
        if (statusOf(err) === 429) break

        if (!isRetryable(err)) break

        if (attempt === 1) {
          await sleep(RETRY_DELAY_MS)
        }
      }
    }
  }

  // 只用 Gemini：失敗就抛出，不碰備援
  if (provider === 'gemini') {
    throw lastError || new Error('Gemini 呼叫失敗')
  }

  // auto：Gemini 全部失敗 → 依序試免費備援
  try {
    return await runFallbacks(fallbackProviders(), contents)
  } catch (fallbackError) {
    throw lastError || fallbackError
  }
}

module.exports = {
  generateGeminiText
}
