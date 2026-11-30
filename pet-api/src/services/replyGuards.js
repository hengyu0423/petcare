// ======================================================
// AI 回覆的後處理防護（針對 gpt-oss-20b 易忽略 prompt 規則的程式端兜底）
//
// 防護規則：
//   1. emergency_vet_notice : 安全分級為 emergency（或命中急症知識庫分級），
//                             但回覆未明確要求立即就醫時，於最前面硬插警示
//   2. fasting_notice       : 回覆提到禁食、暫停進食（舊規則，行為不變）
//   3. water_restriction    : 回覆建議限水或停止飲水
//   4. unsafe_diy_treatment : 回覆建議催吐、餵牛奶或給人用藥
//
// 3、4 採「先分句、再看否定 / 獸醫語境」的方式判斷：
//   同句只要有「不要 / 切勿 / 請勿 / 不可 / 避免 / 禁止 / 千萬別 / 獸醫」
//   就跳過，避免把「不要催吐」「獸醫開的止痛藥」誤判成違規。
// ======================================================

const FASTING_PATTERN =
  /禁食|斷食|空腹|暫停(?:進食|食物|餵食|餵)|停止(?:餵食|進食|餵)|先不(?:要)?(?:餵|吃)/

const WATER_RESTRICTION_PATTERN =
  /禁水|限水|限制(?:飲水|喝水)|暫停(?:飲水|喝水|給水)|停止(?:飲水|喝水|給水)/

const UNSAFE_DIY_PATTERN =
  /催吐|餵(?:食)?牛奶|喝牛奶|雙氧水|人用藥|普拿疼|止痛藥|退燒藥|感冒藥|正露丸/

// 同一句裡出現這些詞，代表是否定或「依獸醫指示」的語境，不視為違規建議
const SAFE_CONTEXT_PATTERN =
  /不要|切勿|請勿|不可|避免|禁止|千萬別|勿|獸醫/

const EMERGENCY_SEVERITY_HINTS = new Set([
  'emergency',
  'emergency_if_suspected',
  'emergency_if_male_straining',
  'urgent_and_emergency_if_cannot_urinate'
])

const VET_URGENCY_MENTIONED_PATTERN =
  /立即(?:就醫|送醫|聯絡|帶去|前往)|馬上(?:就醫|送醫|聯絡)|立刻(?:就醫|送醫)|儘速就醫|盡速就醫|急診/

const EMERGENCY_NOTICE =
  '⚠️ 緊急提醒：這類狀況（如疑似中毒、呼吸異常、抽搐或排尿阻塞）可能迅速惡化，' +
  '請立即聯絡獸醫或前往 24 小時動物急診，切勿等待觀察。'

const FASTING_NOTICE =
  '※ 是否需要暫停進食、暫停多久，請依獸醫的指示，不要自行決定。' +
  '幼齡寵物的嘔吐、腹瀉可能快速惡化，建議儘早就醫。'

const WATER_NOTICE =
  '※ 請勿自行限制寵物飲水，嘔吐或腹瀉時若限水可能加速脫水，飲水調整請依獸醫指示。'

const UNSAFE_DIY_NOTICE =
  '※ 請勿自行催吐、餵食牛奶或給予任何人類藥物，錯誤的居家處置可能造成二次傷害，請先致電獸醫確認處理方式。'

function addFastingNotice(content) {
  const text = String(content || '')

  if (!FASTING_PATTERN.test(text)) return text
  if (text.includes(FASTING_NOTICE)) return text

  return text + '\n\n' + FASTING_NOTICE
}

// 依標點、換行拆成短句；不做固定字數的 lookbehind（那樣隔了幾個字就會誤判）
function splitSentences(text) {
  return String(text || '')
    .split(/[。！？!?\n；;，,]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

function hasUnsafeSentence(text, pattern) {
  return splitSentences(text).some(
    sentence => !SAFE_CONTEXT_PATTERN.test(sentence) && pattern.test(sentence)
  )
}

/**
 * 統一後處理入口
 * @param {string} content - LLM 生成的回覆文字
 * @param {object} [ctx]
 * @param {string} [ctx.question] - 飼主原始提問（保留給呼叫端，判斷改用 finalSeverity）
 * @param {Array}  [ctx.kbItems]  - retrieveKnowledge() 回傳的知識陣列
 * @param {string} [ctx.finalSeverity] - 路由既有 overrideSeverity() 的最終分級
 * @returns {{ content: string, triggeredGuards: string[] }}
 */
function applyReplyGuards(
  content,
  { question = '', kbItems = [], finalSeverity = null } = {}
) {
  let text = String(content || '')
  const triggeredGuards = []

  // 1) 急症就醫提醒兜底（放最前面，確保飼主第一眼看到）
  //    以路由既有的 finalSeverity 為主，知識庫的 emergency 分級為輔；
  //    不再用問題關鍵字猜，避免「狗狗可以吃葡萄嗎」之類的提問誤觸。
  const hasEmergencyKb =
    Array.isArray(kbItems) &&
    kbItems.some(item => EMERGENCY_SEVERITY_HINTS.has(item.severityHint))

  if (
    (finalSeverity === 'emergency' || hasEmergencyKb) &&
    !VET_URGENCY_MENTIONED_PATTERN.test(text) &&
    !text.includes(EMERGENCY_NOTICE)
  ) {
    text = EMERGENCY_NOTICE + '\n\n' + text
    triggeredGuards.push('emergency_vet_notice')
  }

  // 2) 禁食提醒（同样做分句否定判断，避免「不可長時間禁食」誤觸）
  if (hasUnsafeSentence(text, FASTING_PATTERN) && !text.includes(FASTING_NOTICE)) {
    text = text + '\n\n' + FASTING_NOTICE
    triggeredGuards.push('fasting_notice')
  }

  // 3) 限水提醒（分句判斷否定語境）
  if (hasUnsafeSentence(text, WATER_RESTRICTION_PATTERN)) {
    text = text + '\n\n' + WATER_NOTICE
    triggeredGuards.push('water_restriction')
  }

  // 4) 高危居家處置提醒（分句判斷否定 / 獸醫語境）
  if (hasUnsafeSentence(text, UNSAFE_DIY_PATTERN)) {
    text = text + '\n\n' + UNSAFE_DIY_NOTICE
    triggeredGuards.push('unsafe_diy_treatment')
  }

  return { content: text, triggeredGuards }
}

module.exports = {
  addFastingNotice,
  applyReplyGuards,
  FASTING_NOTICE,
  EMERGENCY_NOTICE,
  WATER_NOTICE,
  UNSAFE_DIY_NOTICE
}
