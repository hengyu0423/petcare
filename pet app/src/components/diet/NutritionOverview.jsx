import { Link } from 'react-router-dom'

// ======================================================
// 今日飲食總覽（精簡版）
//
// 只保留一般飼主最需要的四件事：
//   實際攝取、建議值、建議範圍、狀態。
// 其餘細節（餐次完成度、營養比例）交給下面的計畫與紀錄，
// 避免同一頁重複顯示。
// ======================================================

// 狀態：標籤用「實心底 + 深字」（不用半透明，深綠底上才看得清）
const STATUS = {
  no_data: { label: '尚無紀錄', chip: 'bg-white/20 text-paper', icon: 'dash' },
  no_target: { label: '無法估算', chip: 'bg-white/20 text-paper', icon: 'dash' },
  under: { label: '低於建議範圍', chip: 'bg-honey text-pine-900', icon: 'down' },
  in_range: { label: '在建議範圍內', chip: 'bg-lime text-pine-900', icon: 'check' },
  over: { label: '超出建議範圍', chip: 'bg-clay-200 text-clay-700', icon: 'up' }
}

function StatusIcon({ name }) {
  const common = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }
  if (name === 'check') return <svg {...common}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
  if (name === 'down') return <svg {...common}><path d="M12 5v14M6 13l6 6 6-6" /></svg>
  if (name === 'up') return <svg {...common}><path d="M12 19V5M6 11l6-6 6 6" /></svg>
  return <svg {...common}><path d="M6 12h12" /></svg>
}

function formatKcal(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return Math.round(number).toLocaleString('zh-TW')
}

// 一句人話：直接說「還差多少／還能吃多少／超過多少」
function plainSentence({ status, hasData, hasTarget, actual, minKcal, maxKcal }) {
  if (!hasData) return { main: '今天還沒有餵食紀錄', sub: '新增一筆後，這裡會自動顯示今天吃了多少。' }
  if (!hasTarget) return { main: '還不能判斷吃得夠不夠', sub: '需要體重資料才能估算建議範圍。' }
  if (status === 'over' && actual > maxKcal)
    return { main: `已超過建議上限 ${formatKcal(actual - maxKcal)} kcal`, sub: '今天剩下的餐次可以少餵一點。' }
  if (status === 'under' && actual < minKcal)
    return { main: `還差 ${formatKcal(minKcal - actual)} kcal 才到建議範圍`, sub: '看一下下面的計畫，把還沒餵的餐補上。' }
  return { main: `在建議範圍內，距離上限還有 ${formatKcal(Math.max(maxKcal - actual, 0))} kcal`, sub: '照目前的節奏繼續就好。' }
}

export default function NutritionOverview({
  dateLabel,
  target,
  actualKcal,
  hasData,
  status
}) {
  const info = STATUS[status] || STATUS.no_data

  const targetKcal = Number(target?.targetKcal)
  const minKcal = Number(target?.minKcal)
  const maxKcal = Number(target?.maxKcal)

  const hasTarget = Number.isFinite(targetKcal) && targetKcal > 0 && Number.isFinite(minKcal) && Number.isFinite(maxKcal)
  const actual = hasData ? Number(actualKcal) : null
  const text = plainSentence({ status, hasData, hasTarget, actual, minKcal, maxKcal })

  // 量表的最大值：讓「建議範圍」落在中段、超標區也看得到
  const ceiling = hasTarget ? Math.max(maxKcal * 1.3, actual || 0, targetKcal) : 1
  const pct = value => Math.min(Math.max((Number(value) / ceiling) * 100, 0), 100)

  const lowW = hasTarget ? pct(minKcal) : 0
  const bandW = hasTarget ? Math.max(pct(maxKcal) - pct(minKcal), 1) : 0
  const highW = hasTarget ? Math.max(100 - pct(maxKcal), 0) : 0
  const markerAt = hasData && hasTarget ? pct(actual) : null
  // 數值標籤夾在 8%~92% 之間，避免被卡片邊緣切掉
  const pillAt = markerAt === null ? null : Math.min(Math.max(markerAt, 9), 91)
  const narrowBand = bandW < 14
  // 區域標籤放在遠離指針的一側，避免被白色指針壓到
  const lowAlign = markerAt !== null && markerAt < lowW / 2 ? 'justify-end pr-3' : 'justify-start pl-3'
  const highAlign = markerAt !== null && markerAt > 100 - highW / 2 ? 'justify-start pl-3' : 'justify-end pr-3'

  return (
    <div className="forest-band rounded-3xl bg-pine-800 px-5 pb-9 pt-9 text-paper shadow-card sm:px-7">
      {/* 標題列：日期 + 狀態標籤 */}
      <div className="relative flex flex-wrap items-center justify-between gap-3">
        <p className="text-base font-extrabold text-lime">{dateLabel}飲食</p>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-extrabold ${info.chip}`}>
          <StatusIcon name={info.icon} />
          {info.label}
        </span>
      </div>

      {/* 主數字 */}
      <div className="relative mt-3 flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        {hasData ? (
          <>
            <p className="font-brand text-6xl font-extrabold leading-none tabular-nums text-paper sm:text-7xl">
              {formatKcal(actual)}
            </p>
            <span className="text-xl font-bold text-paper/90">kcal</span>
          </>
        ) : (
          <p className="font-brand text-4xl font-extrabold leading-none text-paper sm:text-5xl">尚未記錄</p>
        )}
        {hasTarget && (
          <span className="text-base font-semibold text-paper/85">
            / 建議 {formatKcal(targetKcal)} kcal
          </span>
        )}
      </div>

      {/* 一句人話 */}
      <p className="relative mt-4 text-lg font-bold leading-snug text-paper">{text.main}</p>
      <p className="relative mt-1 text-sm leading-relaxed text-paper/85">{text.sub}</p>

      {/* 量表：偏低 | 建議範圍 | 超標，標出今天的位置 */}
      {hasTarget && (
        <div className="relative mt-7" role="img" aria-label={`建議範圍 ${formatKcal(minKcal)} 到 ${formatKcal(maxKcal)} kcal${hasData ? `，今天 ${formatKcal(actual)} kcal` : ''}`}>
          {/* 今天的位置（數值標籤 + 指針） */}
          {markerAt !== null && (
            <>
              <span
                className="absolute -top-8 -translate-x-1/2 whitespace-nowrap rounded-lg bg-white px-2.5 py-1 text-sm font-extrabold tabular-nums text-pine-900 shadow"
                style={{ left: `${pillAt}%` }}
              >
                今天 {formatKcal(actual)}
              </span>
              <span
                className="absolute -top-2 z-10 h-0 w-0 -translate-x-1/2 border-x-[7px] border-t-[9px] border-x-transparent border-t-white"
                style={{ left: `${markerAt}%` }}
              />
            </>
          )}

          <div className="relative flex h-9 overflow-hidden rounded-xl ring-2 ring-white/50">
            <div className={`flex items-center bg-pine-900/75 ${lowAlign}`} style={{ width: `${lowW}%` }}>
              {lowW >= 20 && <span className="text-sm font-bold text-paper">偏低</span>}
            </div>
            <div className="flex items-center justify-center bg-lime" style={{ width: `${bandW}%` }}>
              {bandW >= 24 && <span className="text-sm font-extrabold text-pine-900">建議範圍</span>}
            </div>
            <div className={`flex items-center bg-clay-700/85 ${highAlign}`} style={{ width: `${highW}%` }}>
              {highW >= 16 && <span className="text-sm font-bold text-paper">超標</span>}
            </div>
            {markerAt !== null && (
              <span
                className="absolute inset-y-0 w-1 -translate-x-1/2 bg-white shadow-[0_0_0_2px_var(--color-pine-900)]"
                style={{ left: `${markerAt}%` }}
              />
            )}
          </div>

          {/* 範圍兩端的數字（真正重要的是這兩個，不是 0）；範圍太窄放不下時改由下方圖例說明 */}
          {!narrowBand && (
            <div className="relative mt-2 h-5 text-sm font-bold tabular-nums text-paper">
              <span className="absolute -translate-x-1/2" style={{ left: `${pct(minKcal)}%` }}>{formatKcal(minKcal)}</span>
              <span className="absolute -translate-x-1/2" style={{ left: `${pct(maxKcal)}%` }}>{formatKcal(maxKcal)}</span>
            </div>
          )}

          {/* 圖例：不論色帶多窄，都明確說出「綠色＝建議範圍」 */}
          <p className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-paper">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-3 w-3 rounded-sm bg-lime" aria-hidden="true" />
              建議範圍 {formatKcal(minKcal)}–{formatKcal(maxKcal)} kcal
            </span>
            <span className="inline-flex items-center gap-1.5 text-paper/85">
              <span className="h-3 w-1 rounded-sm bg-white" aria-hidden="true" />
              今天吃的位置
            </span>
          </p>
        </div>
      )}

      <div className="relative mt-4 flex justify-end">
        <Link
          to="/weekly-report"
          className="text-sm font-extrabold text-lime underline-offset-4 transition-colors hover:text-paper hover:underline"
        >
          查看健康週報 →
        </Link>
      </div>
    </div>
  )
}
