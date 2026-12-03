// ======================================================
// 列出 OpenRouter 目前「免費 + 支援圖片輸入」的模型 ID
//
// 用法：
//   node scripts/list-openrouter-vision.js
// ======================================================

async function main() {
  const response = await fetch('https://openrouter.ai/api/v1/models')

  if (!response.ok) {
    console.error('查詢失敗：HTTP', response.status)
    process.exit(1)
  }

  const { data } = await response.json()

  const freeVision = (data || []).filter(model => {
    const isFree = String(model?.pricing?.prompt) === '0'
    const inputModalities = model?.architecture?.input_modalities

    return (
      isFree &&
      Array.isArray(inputModalities) &&
      inputModalities.includes('image')
    )
  })

  console.log(`免費且支援圖片的模型共 ${freeVision.length} 個：\n`)

  for (const model of freeVision) {
    console.log(model.id)
  }
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
