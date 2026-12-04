import { useEffect, useRef, useState } from 'react'
import MascotCat from '../brand/MascotCat'
import PetIcon from '../brand/PetIcon'

/* 與側邊欄同一套單色描邊圖示 */
const Icon = {
  sparkle: (
    <>
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
      <path d="M6.5 6.5 9 9M15 15l2.5 2.5M17.5 6.5 15 9M9 15l-2.5 2.5" />
    </>
  ),
  paw: (
    <>
      <ellipse cx="7.6" cy="10" rx="1.9" ry="2.4" />
      <ellipse cx="12" cy="7.6" rx="1.9" ry="2.4" />
      <ellipse cx="16.4" cy="10" rx="1.9" ry="2.4" />
      <ellipse cx="19.4" cy="14" rx="1.8" ry="2.2" />
      <path d="M12.2 12.4c2.6 0 4.8 2 4.8 4.2 0 1.9-1.7 2.9-4.8 2.9s-4.8-1-4.8-2.9c0-2.2 2.2-4.2 4.8-4.2Z" />
    </>
  ),
  bowl: (
    <>
      <path d="M4 12h16" />
      <path d="M5.5 12a6.5 6.5 0 0 0 13 0" />
      <path d="M10 18.5h4" />
    </>
  ),
  stethoscope: (
    <>
      <path d="M6 4v6a5 5 0 0 0 10 0V4" />
      <path d="M6 4H4M18 4h-2" />
      <path d="M11 15v2a4 4 0 0 0 8 0v-1" />
      <circle cx="19" cy="13" r="1.6" />
    </>
  ),
  camera: (
    <>
      <rect x="3" y="8" width="13" height="10" rx="2" />
      <path d="M16 11l5-2.5v9L16 15" />
    </>
  ),
  clipboard: (
    <>
      <rect x="5.5" y="5" width="13" height="16" rx="2" />
      <path d="M9 5V3.8A.8.8 0 0 1 9.8 3h4.4a.8.8 0 0 1 .8.8V5" />
      <path d="M9.5 11h5M9.5 15h3.5" />
    </>
  ),
  wallet: (
    <>
      <rect x="3.5" y="7" width="17" height="11.5" rx="2" />
      <path d="M15.5 12.75h.01" />
      <path d="M3.5 10h17" />
    </>
  ),
  check: <path d="M5 12.5 9.5 17 19 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  arrowRight: (
    <>
      <path d="M5 12h14" />
      <path d="M13 6l6 6-6 6" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />
}

function SvgIcon({ children, size = 20, strokeWidth = 1.8 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      {children}
    </svg>
  )
}

/* 滑鼠游標：預覽畫面裡用來暗示「點這裡」 */
function Cursor({ className = '' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={`h-5 w-5 drop-shadow-[0_2px_4px_rgba(24,48,31,0.35)] ${className}`}
      aria-hidden="true"
    >
      <path
        d="M4 3.2 11.6 20l2.1-6.6L20 11 4 3.2Z"
        fill="#18301f"
        stroke="#fffdf6"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

const STEPS = [
  {
    key: 'welcome',
    label: '歡迎使用',
    icon: Icon.sparkle,
    tone: 'honey',
    url: 'pawcare.me/dashboard',
    desc: '一分鐘認識 PawCare。左側選單就是你的毛孩照護地圖，之後也能從「使用教學」重新打開。'
  },
  {
    key: 'pets',
    label: '我的寵物',
    icon: Icon.paw,
    tone: 'pine',
    url: 'pawcare.me/pets',
    desc: '飲食、健康、體重、花費都會掛在毛孩身上。先建立檔案，其他功能才知道要記錄誰。'
  },
  {
    key: 'diet',
    label: '飲食管理',
    icon: Icon.bowl,
    tone: 'water',
    url: 'pawcare.me/diet',
    desc: '選毛孩、選飼料、填份量，系統會自動估算熱量與營養，今天吃了多少一眼就知道。'
  },
  {
    key: 'health',
    label: '健康諮詢',
    icon: Icon.stethoscope,
    tone: 'plum',
    url: 'pawcare.me/health-consult',
    desc: '描述症狀與最近狀況，AI 會給初步建議、嚴重程度與知識庫來源，再決定要不要看醫生。'
  },
  {
    key: 'report',
    label: '健康週報',
    icon: Icon.clipboard,
    tone: 'pine',
    url: 'pawcare.me/weekly-report',
    desc: '選好一週，AI 會把飲食、體重與活動記錄整理成一份週報，過去的也能翻閱。'
  },
  {
    key: 'camera',
    label: '即時監控',
    icon: Icon.camera,
    tone: 'blush',
    url: 'pawcare.me/pet-cam',
    desc: '連接攝影機就能看到即時畫面，貓砂盆次數與停留時間也會自動統計。'
  },
  {
    key: 'money',
    label: '財務管理',
    icon: Icon.wallet,
    tone: 'honey',
    url: 'pawcare.me/expenses',
    desc: '飼料、看診、用品都能記下來，搭配支出報表，月底就知道錢花到哪裡。'
  }
]

const TONES = {
  honey: { tile: 'bg-honey-100 text-honey-deep', active: 'border-honey-200 bg-honey-100 text-pine-900' },
  pine: { tile: 'bg-pine-50 text-pine-700', active: 'border-pine-200 bg-pine-50 text-pine-900' },
  water: { tile: 'bg-water-50 text-water-700', active: 'border-water-100 bg-water-50 text-pine-900' },
  plum: { tile: 'bg-plum-50 text-plum-700', active: 'border-plum-50 bg-plum-50 text-pine-900' },
  blush: { tile: 'bg-blush-50 text-blush-700', active: 'border-blush-50 bg-blush-50 text-pine-900' }
}

/* ---------- 各步驟的動畫預覽 ---------- */

function WelcomePreview() {
  return (
    <div className="flex h-full flex-col items-center justify-center text-center">
      <div className="relative">
        <span className="onboarding-pulse-ring absolute inset-2 rounded-full border-2 border-honey" />
        <MascotCat size={104} className="relative h-[104px] w-[104px]" />
      </div>
      <p className="mt-2 font-brand text-base font-extrabold text-pine-900 sm:text-lg">
        今天也要好好照顧毛孩
      </p>
      <p className="mt-1 text-[11px] text-ink-soft">飲食、健康、監控，全部在同一個地方</p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        {['飲食紀錄', 'AI 問診', '即時影像'].map((label, index) => (
          <span
            key={label}
            className="onboarding-float rounded-full border border-hair bg-white px-3 py-1.5 text-[11px] font-bold text-pine-700 shadow-sm"
            style={{ animationDelay: `${index * 220}ms` }}
          >
            {label}
          </span>
        ))}
      </div>
    </div>
  )
}

function PetsPreview() {
  const pets = [
    {
      name: '阿橘',
      species: 'cat',
      breed: '虎斑',
      meta: '2 歲 3 個月',
      stage: '成貓',
      stageCls: 'border-pine-100 bg-pine-50 text-pine-700',
      weight: '4.2 kg',
      birthday: '8 天後生日'
    },
    {
      name: '小黑',
      species: 'dog',
      breed: '柴犬',
      meta: '1 歲 2 個月',
      stage: '成犬',
      stageCls: 'border-pine-100 bg-pine-50 text-pine-700',
      weight: '8.6 kg'
    },
    {
      name: '豆豆',
      species: 'rabbit',
      breed: '垂耳兔',
      meta: '6 個月',
      stage: '幼兔',
      stageCls: 'border-water-100 bg-water-50 text-water-700',
      weight: '1.8 kg'
    }
  ]

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-extrabold text-pine-900">
            我的<span className="text-honey-deep">寵物</span>
          </p>
          <p className="mt-0.5 text-[9px] text-ink-faint">共 3 隻・點進去可看體重與健康紀錄</p>
        </div>
        <div className="onboarding-spotlight relative flex shrink-0 max-w-full">
          <span className="inline-flex items-center gap-1 rounded-xl bg-honey px-2.5 py-1 text-[10px] font-extrabold text-pine-900 shadow-press">
            <SvgIcon size={11} strokeWidth={2.4}>{Icon.plus}</SvgIcon>
            新增寵物
          </span>
          <Cursor className="onboarding-cursor absolute -bottom-7 -right-3" />
        </div>
      </div>

      <div className="mt-2.5 grid grid-cols-3 gap-1.5">
        {pets.map((pet, index) => (
          <div
            key={pet.name}
            className="onboarding-pop rounded-2xl border border-hair bg-plate p-2 shadow-card"
            style={{ animationDelay: `${index * 110}ms` }}
          >
            <PetIcon species={pet.species} breed={pet.breed} size={30} />
            <p className="mt-1 truncate text-[11px] font-bold text-pine-900">{pet.name}</p>
            <p className="truncate text-[8px] text-ink-soft">
              {pet.breed} · {pet.meta}
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <span className={`rounded-full border px-1.5 py-0.5 text-[8px] font-semibold ${pet.stageCls}`}>
                {pet.stage}
              </span>
              <span className="rounded-full border border-line bg-cream px-1.5 py-0.5 text-[8px] text-ink-soft">
                {pet.weight}
              </span>
              {pet.birthday && (
                <span className="rounded-full border border-honey-200 bg-warm px-1.5 py-0.5 text-[8px] font-semibold text-honey-deep">
                  {pet.birthday}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      <p className="mt-auto rounded-xl border border-dashed border-honey-300 bg-honey-50 px-3 py-2 text-[10px] font-bold text-honey-ink">
        每筆飲食、健康與花費，都會自動歸到選中的毛孩
      </p>
    </div>
  )
}

function DietPreview() {
  return (
    <div className="flex h-full flex-col">
      {/* 標題列 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <PetIcon species="cat" breed="虎斑" size={24} />
          <p className="truncate text-[11px] font-bold text-pine-900">
            阿橘 的 <span className="text-honey-deep">飲食管理</span>
          </p>
        </div>
        <div className="onboarding-spotlight relative flex shrink-0 max-w-full">
          <span className="inline-flex items-center gap-1 rounded-xl bg-honey px-2 py-1 text-[9px] font-extrabold text-pine-900 shadow-press">
            <SvgIcon size={10} strokeWidth={2.4}>{Icon.plus}</SvgIcon>
            新增餵食
          </span>
          <Cursor className="onboarding-cursor absolute -bottom-7 -right-2" />
        </div>
      </div>

      {/* 分頁：今天／趨勢／AI 建議 */}
      <div className="mt-1.5 flex w-fit items-center gap-0.5 rounded-full border border-hair bg-plate p-0.5 shadow-card">
        {['今天', '趨勢', 'AI 建議'].map((tab, index) => (
          <span
            key={tab}
            className={`rounded-full px-2.5 py-0.5 text-[9px] font-bold ${
              index === 0 ? 'bg-pine-800 text-warm shadow-sm' : 'text-ink-soft'
            }`}
          >
            {tab}
          </span>
        ))}
      </div>

      {/* 今日總覽：深綠量表 */}
      <div className="forest-band mt-1.5 rounded-xl bg-pine-800 px-2.5 pb-4 pt-2 text-paper">
        <div className="relative z-10">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[9px] font-extrabold text-lime">今天飲食</p>
            <span className="inline-flex items-center gap-1 rounded-full bg-lime px-1.5 py-0.5 text-[8px] font-extrabold text-pine-900">
              在建議範圍內
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="font-brand text-2xl font-extrabold leading-none tabular-nums">420</span>
            <span className="text-[9px] font-bold text-paper/90">kcal</span>
            <span className="text-[8px] font-semibold text-paper/80">/ 建議 520 kcal</span>
          </div>
          <div className="relative mt-2 flex h-3 overflow-hidden rounded-md ring-1 ring-white/40">
            <span className="flex items-center justify-start bg-pine-900/75 pl-1 text-[7px] font-bold" style={{ width: '22%' }}>
              偏低
            </span>
            <span className="flex flex-1 items-center justify-center bg-lime text-[7px] font-extrabold text-pine-900">
              建議範圍
            </span>
            <span className="flex items-center justify-end bg-clay-700/85 pr-1 text-[7px] font-bold" style={{ width: '18%' }}>
              超標
            </span>
            <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white" style={{ left: '62%' }} />
          </div>
          <div className="mt-1 flex items-center justify-between text-[7px] font-bold text-paper/85">
            <span>建議範圍 420–560 kcal</span>
            <span className="text-lime">查看健康週報 →</span>
          </div>
        </div>
      </div>

      {/* 今日餵食紀錄 */}
      <div className="mt-1.5 space-y-1">
        {[
          { meal: '早餐', food: '雞肉乾糧', amount: '40 g', kcal: '148 kcal' },
          { meal: '晚餐', food: '鮭魚濕食', amount: '85 g', kcal: '272 kcal' }
        ].map(row => (
          <div key={row.meal} className="flex items-center gap-2 rounded-xl border border-hair bg-plate px-2 py-1">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-lg bg-honey-100 text-honey-deep">
              <SvgIcon size={10} strokeWidth={2}>{Icon.bowl}</SvgIcon>
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[9px] font-bold text-pine-900">{row.food}</p>
              <p className="text-[8px] text-ink-faint">{row.meal} · {row.amount}</p>
            </div>
            <span className="shrink-0 text-[9px] font-bold text-ink-soft">{row.kcal}</span>
          </div>
        ))}
      </div>

      <div className="mt-auto flex items-center justify-between rounded-xl border border-dashed border-honey-300 bg-honey-50 px-3 py-1.5">
        <span className="text-[9px] font-bold text-honey-ink">＋ 記錄下一餐，AI 會估算熱量</span>
      </div>
    </div>
  )
}

function HealthPreview() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <PetIcon species="cat" breed="虎斑" size={24} />
          <p className="truncate text-[11px] font-bold text-pine-900">
            阿橘 的 <span className="text-plum-700">健康諮詢</span>
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-plum-50 px-2 py-0.5 text-[9px] font-bold text-plum-700">AI 助手</span>
      </div>

      <div className="mt-2 space-y-1.5">
        <div className="ml-auto w-fit max-w-[84%] rounded-2xl rounded-tr-sm bg-pine-800 px-2.5 py-1.5 text-[9px] leading-relaxed text-warm">
          牠今天一直抓耳朵，耳朵看起來紅紅的
        </div>

        <div className="flex items-start gap-1.5">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-honey text-pine-900">
            <SvgIcon size={12} strokeWidth={2}>{Icon.paw}</SvgIcon>
          </span>
          <div className="onboarding-chat-in max-w-[88%] rounded-2xl rounded-tl-sm border border-hair bg-plate px-2.5 py-1.5 text-[9px] leading-relaxed text-ink-body">
            <span className="mb-1 inline-flex items-center gap-1 rounded-full border border-pine-100 bg-pine-50 px-1.5 py-0.5 text-[8px] font-bold text-pine-700">
              <SvgIcon size={9} strokeWidth={2.4}>{Icon.check}</SvgIcon>
              一般健康建議
            </span>
            <p>可能是耳朵發炎或過敏。先觀察有沒有分泌物、異味，並避免牠繼續抓傷。</p>
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="text-[7px] font-bold text-ink-faint">知識庫</span>
              <span className="rounded-full bg-pine-50 px-1.5 py-0.5 text-[8px] font-bold text-pine-700">耳朵護理</span>
              <span className="rounded-full bg-pine-50 px-1.5 py-0.5 text-[8px] font-bold text-pine-700">就醫時機</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 pl-7">
          {[0, 1, 2].map(i => (
            <span
              key={i}
              className="onboarding-typing h-1.5 w-1.5 rounded-full bg-ink-faint"
              style={{ animationDelay: `${i * 180}ms` }}
            />
          ))}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-1">
        {['耳朵有異味', '食慾下降', '一直抓癢'].map(q => (
          <span key={q} className="rounded-full border border-hair bg-plate px-2 py-0.5 text-[8px] font-bold text-ink-soft">
            {q}
          </span>
        ))}
      </div>

      <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-pine-100 bg-pine-50 px-2.5 py-1.5 text-[8px] font-semibold text-pine-800">
        <SvgIcon size={11} strokeWidth={2}>{Icon.stethoscope}</SvgIcon>
        已將「耳朵搔癢」記錄到阿橘的健康紀錄
      </div>

      <div className="mt-auto rounded-xl border border-clay-200 bg-clay-50 px-2.5 py-1.5 text-[8px] leading-relaxed text-clay">
        AI 建議僅供初步參考；呼吸困難、持續嘔吐或意識不清，請立刻就醫。
      </div>
    </div>
  )
}

function ReportPreview() {
  return (
    <div className="flex h-full flex-col gap-1.5">
      {/* 週報橫幅 */}
      <div className="forest-band rounded-xl bg-pine-800 px-2.5 pb-4 pt-2 text-warm">
        <div className="relative z-10 flex items-center gap-2">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-honey text-pine-900">
            <PetIcon species="cat" breed="虎斑" size={26} />
          </span>
          <div className="min-w-0">
            <p className="font-mono text-[8px] font-bold tracking-[0.16em] text-lime">AI 健康週報</p>
            <p className="font-brand text-sm font-extrabold leading-tight">阿橘</p>
            <p className="text-[8px] text-warm/80 whitespace-nowrap">12月1日 ～ 12月7日</p>
          </div>
          <span className="ml-auto shrink-0 rounded-full bg-white/15 px-1.5 py-0.5 text-[8px] font-semibold">本週</span>
        </div>
      </div>

      {/* 選週 + 生成 */}
      <div className="rounded-xl border border-hair bg-plate p-1.5">
        <div className="flex items-center gap-1.5">
          <span className="flex h-6 w-6 rotate-180 items-center justify-center rounded-lg bg-cream text-pine-800">
            <SvgIcon size={11} strokeWidth={2}>{Icon.arrowRight}</SvgIcon>
          </span>
          <span className="flex-1 rounded-lg border border-sand bg-cream px-2 py-1 text-center text-[9px] font-semibold text-ink">
            2026-12-01
          </span>
          <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-cream text-pine-800">
            <SvgIcon size={11} strokeWidth={2}>{Icon.arrowRight}</SvgIcon>
          </span>
        </div>
        <div className="onboarding-spotlight relative mt-1.5">
          <div className="flex items-center justify-center gap-1 rounded-lg bg-honey py-1.5 text-[9px] font-extrabold text-pine-900 shadow-press whitespace-nowrap">
            <SvgIcon size={11} strokeWidth={2}>{Icon.sparkle}</SvgIcon>
            生成這一週的 AI 健康週報
          </div>
          <Cursor className="onboarding-cursor absolute -bottom-7 right-5" />
        </div>
      </div>

      {/* 分析結果 */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-hair bg-plate">
        <div className="flex items-center justify-between gap-2 bg-pine-700 px-2.5 py-1.5 text-warm">
          <div className="min-w-0">
            <p className="text-[8px] font-semibold text-honey">AI 分析結果</p>
            <p className="truncate text-[10px] font-bold">阿橘 的健康週報</p>
          </div>
          <span className="shrink-0 rounded-full bg-white/15 px-1.5 py-0.5 text-[8px]">12/1 ～ 12/7</span>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden p-2">
          <p className="text-[8px] font-bold text-pine-900">本週摘要</p>
          <p className="mt-0.5 text-[8px] leading-relaxed text-ink-soft">
            飲食落在建議範圍內、體重穩定；耳朵搔癢紀錄 2 次，建議持續觀察並保持乾燥。
          </p>
          <div className="mt-1 flex flex-wrap gap-1">
            <span className="rounded-full bg-pine-50 px-1.5 py-0.5 text-[8px] font-bold text-pine-700">飲食正常</span>
            <span className="rounded-full bg-honey-50 px-1.5 py-0.5 text-[8px] font-bold text-honey-text">耳朵留意</span>
            <span className="rounded-full bg-water-50 px-1.5 py-0.5 text-[8px] font-bold text-water-700">活動量足夠</span>
          </div>
          <p className="mt-1 text-[7px] leading-relaxed text-ink-faint">
            週報依系統紀錄整理；攝影機狀態為姿態推測，不等同醫療診斷。
          </p>
        </div>
      </div>
    </div>
  )
}

function CameraPreview() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-extrabold text-pine-900">
          即時<span className="text-honey-deep">監控</span>
        </p>
        <span className="rounded-full border border-honey-200 bg-honey-50 px-2 py-0.5 text-[9px] font-bold text-honey-text">
          Camera 1
        </span>
      </div>

      <div className="relative mt-1.5 min-h-0 flex-1 overflow-hidden rounded-xl bg-pine-900">
        <div
          className="absolute inset-0 opacity-20"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,253,246,0.35) 1px, transparent 1px), linear-gradient(90deg, rgba(255,253,246,0.35) 1px, transparent 1px)',
            backgroundSize: '28px 28px'
          }}
        />

        <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between px-2.5 pt-2">
          <span className="font-mono text-[8px] font-bold tracking-[0.2em] text-paper/85">CAMERA 1</span>
          <span className="inline-flex items-center gap-1 rounded-full bg-lime/15 px-2 py-0.5 font-mono text-[8px] font-bold tracking-widest text-lime">
            <span className="animate-live-ping h-1.5 w-1.5 rounded-full bg-lime" />
            LIVE
          </span>
        </div>

        <div className="absolute left-1/2 top-[42%] h-24 w-24 -translate-x-1/2 -translate-y-1/2 rounded-lg border-2 border-honey/90">
          <span className="absolute -top-5 left-0 rounded bg-honey px-1.5 py-0.5 text-[9px] font-extrabold text-pine-900">
            cat 0.92
          </span>
          <MascotCat size={94} className="h-full w-full" />
        </div>

        <div className="onboarding-scan absolute inset-x-0 h-px bg-honey/70" />

        <div className="absolute inset-x-2 bottom-2 grid grid-cols-[1fr_auto] gap-1.5">
          <div className="rounded-lg bg-white/10 px-2 py-1.5 text-white backdrop-blur">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[8px] font-bold text-white/75">今日行為變化</p>
              <span className="text-[7px] text-white/45">08:00 – 現在</span>
            </div>
            <div className="mt-1 flex h-1.5 overflow-hidden rounded-full">
              <span className="bg-pine-200" style={{ width: '26%' }} />
              <span className="bg-honey" style={{ width: '20%' }} />
              <span className="bg-water-300" style={{ width: '12%' }} />
              <span className="bg-clay-200" style={{ width: '22%' }} />
              <span className="bg-pine-100" style={{ width: '20%' }} />
            </div>
            <div className="mt-0.5 flex justify-between text-[7px] text-white/45">
              <span>休息</span>
              <span>活動</span>
              <span>如廁</span>
              <span>睡覺</span>
              <span>休息</span>
            </div>
          </div>
          <div className="flex flex-col items-center justify-center rounded-lg bg-white/10 px-2.5 py-1.5 text-white backdrop-blur">
            <p className="text-[8px] font-bold text-white/75">今日如廁次數</p>
            <p className="font-brand text-base font-extrabold leading-tight">4 次</p>
            <p className="text-[7px] text-white/45">中位數 32 秒</p>
          </div>
        </div>
      </div>
    </div>
  )
}

function MoneyPreview() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-extrabold text-pine-900">
            財務<span className="text-honey-deep">管理</span>
          </p>
          <p className="mt-0.5 text-[9px] text-ink-faint">記錄每隻寵物的花費</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className="rounded-lg border border-hair-strong bg-plate px-1.5 py-1 text-[8px] font-bold text-pine-800">
            查看報表
          </span>
          <span className="onboarding-spotlight relative inline-flex items-center gap-0.5 rounded-lg bg-honey px-1.5 py-1 text-[8px] font-extrabold text-pine-900 shadow-press max-w-[90%]">
            <SvgIcon size={9} strokeWidth={2.4}>{Icon.plus}</SvgIcon>
            新增支出
            <Cursor className="onboarding-cursor absolute -bottom-7 -right-2" />
          </span>
        </div>
      </div>

      <div className="mt-2 flex items-center gap-2">
        <span className="rounded-lg border border-sand bg-cream px-2 py-1 text-[8px] font-semibold text-ink-soft">
          全部寵物
        </span>
        <div className="ml-auto flex items-center gap-1.5 rounded-xl border border-hair bg-plate px-2 py-1">
          <span className="flex h-5 w-5 items-center justify-center rounded-lg bg-honey-100 text-honey-deep">
            <SvgIcon size={10} strokeWidth={2}>{Icon.wallet}</SvgIcon>
          </span>
          <div>
            <p className="text-[7px] leading-none text-ink-soft">總支出</p>
            <p className="font-brand text-[11px] font-extrabold leading-tight tabular-nums text-pine-900">NT$ 3,280</p>
          </div>
        </div>
      </div>

      <div className="mt-1.5 space-y-1">
        {[
          { title: '皇家室內貓飼料', meta: '阿橘・飼料 / 零食・12/03', amount: 'NT$ 1,200', icon: Icon.bowl, tone: 'bg-honey-50 text-honey-deep' },
          { title: '年度疫苗與健檢', meta: '小黑・醫療 / 看診・12/01', amount: 'NT$ 1,500', icon: Icon.stethoscope, tone: 'bg-clay-50 text-clay' },
          { title: '貓抓板與逗貓棒', meta: '阿橘・玩具 / 用品・11/28', amount: 'NT$ 580', icon: Icon.paw, tone: 'bg-pine-50 text-pine-700' }
        ].map(row => (
          <div key={row.title} className="flex items-center gap-2 rounded-xl border border-hair bg-plate px-2 py-1.5">
            <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-lg ${row.tone}`}>
              <SvgIcon size={12} strokeWidth={2}>{row.icon}</SvgIcon>
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[9px] font-bold text-pine-900">{row.title}</p>
              <p className="truncate text-[8px] text-ink-faint">{row.meta}</p>
            </div>
            <span className="shrink-0 font-brand text-[10px] font-extrabold tabular-nums text-pine-800">{row.amount}</span>
          </div>
        ))}
      </div>

      <p className="mt-auto rounded-xl border border-dashed border-hair-strong bg-white/60 px-3 py-1.5 text-[9px] text-ink-soft">
        報表會依月份與分類整理，月底就知道錢花到哪裡
      </p>
    </div>
  )
}

function Preview({ stepKey }) {
  switch (stepKey) {
    case 'pets':
      return <PetsPreview />
    case 'diet':
      return <DietPreview />
    case 'health':
      return <HealthPreview />
    case 'report':
      return <ReportPreview />
    case 'camera':
      return <CameraPreview />
    case 'money':
      return <MoneyPreview />
    default:
      return <WelcomePreview />
  }
}

function PreviewFrame({ url, stepKey, children }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-hair bg-cream">
      <div className="flex items-center gap-1.5 border-b border-hair bg-white/70 px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-clay-200" />
        <span className="h-2 w-2 rounded-full bg-honey-200" />
        <span className="h-2 w-2 rounded-full bg-pine-200" />
        <div className="ml-2 min-w-0 flex-1 truncate rounded-md bg-white px-2 py-0.5 text-[10px] text-ink-faint">
          {url}
        </div>
      </div>
      <div key={stepKey} className="onboarding-preview-enter h-[280px] p-3 sm:h-[340px] sm:p-4 max-w-full">
        {children}
      </div>
    </div>
  )
}

export default function OnboardingModal({ onClose, userName = '' }) {
  const [stepIndex, setStepIndex] = useState(0)
  const dialogRef = useRef(null)
  const chipRefs = useRef([])

  const step = STEPS[stepIndex]
  const isFirst = stepIndex === 0
  const isLast = stepIndex === STEPS.length - 1

  // 手機版：步驟清單隨著選取的步驟自動捲動
  useEffect(() => {
    chipRefs.current[stepIndex]?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
  }, [stepIndex])

  // 鎖住背景捲動、鍵盤操作與焦點
  useEffect(() => {
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()

    const onKeyDown = e => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowRight') {
        e.preventDefault()
        setStepIndex(i => Math.min(i + 1, STEPS.length - 1))
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setStepIndex(i => Math.max(i - 1, 0))
      } else if (e.key === 'Tab') {
        // 焦點留在導覽內，不要跑到後面的側邊欄
        const focusables = dialogRef.current?.querySelectorAll(
          'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])'
        )
        if (!focusables?.length) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement
        if (e.shiftKey && (active === first || active === dialogRef.current)) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && active === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  const goNext = () => {
    if (isLast) onClose()
    else setStepIndex(i => i + 1)
  }

  const heading = step.key === 'welcome' && userName
    ? `哈囉，${userName}！歡迎來到 PawCare`
    : step.key === 'welcome'
      ? '歡迎來到 PawCare！'
      : '探索 PawCare 更多功能'

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      aria-describedby="onboarding-desc"
      tabIndex={-1}
      className="fixed inset-0 z-[120] overflow-y-auto overflow-x-hidden bg-[linear-gradient(180deg,#f8f4e9_0%,#eef3ec_100%)] outline-none"
    >
      <div className="mx-auto flex min-h-dvh w-full max-w-5xl flex-col px-4 py-5 sm:px-8 sm:py-7">

        {/* 頂部：分段進度 + 關閉 */}
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="flex flex-1 gap-1.5" aria-hidden="true">
            {STEPS.map((s, index) => (
              <div key={s.key} className="h-1.5 flex-1 overflow-hidden rounded-full bg-hair-strong/50">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    index < stepIndex
                      ? 'w-full bg-pine-800'
                      : index === stepIndex
                        ? 'w-full bg-honey'
                        : 'w-0'
                  }`}
                />
              </div>
            ))}
          </div>
          <span className="text-xs font-bold text-ink-soft" aria-live="polite">
            {stepIndex + 1} / {STEPS.length}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="跳過教學"
            className="flex h-8 w-8 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-white hover:text-pine-900"
          >
            <SvgIcon size={16} strokeWidth={2}>{Icon.close}</SvgIcon>
          </button>
        </div>

        {/* 標題 */}
        <div className="mt-7 sm:mt-9">
          <p className="font-brand text-[11px] font-bold tracking-[0.22em] text-honey-deep">
            新手導覽
          </p>
          <h1
            id="onboarding-title"
            className="mt-2 text-2xl font-extrabold tracking-tight text-pine-900 sm:text-3xl md:text-4xl"
          >
            {heading}
          </h1>
          <p
            id="onboarding-desc"
            key={step.key}
            className="onboarding-preview-enter mt-2 min-h-[2.9rem] max-w-2xl break-words text-sm leading-relaxed text-ink-soft sm:min-h-[3.3rem] sm:text-base"
          >
            {step.desc}
          </p>
        </div>

        {/* 主要卡片：左功能清單 + 右動畫預覽 */}
        <div className="mt-5 overflow-hidden rounded-[1.75rem] border border-hair bg-plate shadow-lift sm:mt-6 sm:rounded-[2rem]">
          <div className="grid md:grid-cols-[14.5rem_1fr]">
            <aside className="min-w-0 border-b border-hair bg-warm/45 p-2.5 md:border-b-0 md:border-r md:p-3">
              <div className="no-scrollbar flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
                {STEPS.map((s, index) => {
                  const active = index === stepIndex
                  const tone = TONES[s.tone] || TONES.honey
                  return (
                    <button
                      key={s.key}
                      type="button"
                      ref={el => { chipRefs.current[index] = el }}
                      onClick={() => setStepIndex(index)}
                      aria-current={active ? 'step' : undefined}
                      className={`flex shrink-0 items-center gap-2.5 rounded-2xl border px-2.5 py-2 text-left text-xs font-bold transition-all md:w-full md:px-3 md:py-2.5 md:text-sm ${
                        active
                          ? `${tone.active} shadow-sm`
                          : 'border-transparent text-ink-soft hover:bg-warm-deep hover:text-pine-900'
                      }`}
                    >
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-colors ${
                          active ? tone.tile : 'bg-white text-ink-faint'
                        }`}
                      >
                        <SvgIcon size={16} strokeWidth={1.9}>{s.icon}</SvgIcon>
                      </span>
                      <span className="whitespace-nowrap md:flex-1">{s.label}</span>
                      {index < stepIndex && (
                        <span className="hidden h-4 w-4 items-center justify-center rounded-full bg-pine-800 text-warm md:flex">
                          <SvgIcon size={9} strokeWidth={3}>{Icon.check}</SvgIcon>
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </aside>

            <section className="min-w-0 p-3 sm:p-4 md:p-5">
              <PreviewFrame url={step.url} stepKey={step.key}>
                <Preview stepKey={step.key} />
              </PreviewFrame>
            </section>
          </div>
        </div>

        {/* 底部：跳過 + 上一步／下一步 */}
        <div className="relative mt-4 flex flex-col-reverse items-center gap-3 sm:mt-5 sm:flex-row sm:justify-center">
          <button
            type="button"
            onClick={onClose}
            className="text-sm font-bold text-ink-faint transition-colors hover:text-pine-900 sm:absolute sm:left-1/2 sm:-translate-x-1/2"
          >
            跳過導覽
          </button>

          <div className="flex w-full items-center justify-end gap-2 sm:ml-auto sm:w-auto">
            {!isFirst && (
              <button
                type="button"
                onClick={() => setStepIndex(i => Math.max(i - 1, 0))}
                className="rounded-xl px-4 py-3 text-sm font-bold text-ink-soft transition-colors hover:bg-white hover:text-pine-900"
              >
                上一頁
              </button>
            )}
            <button
              type="button"
              onClick={goNext}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-honey px-7 py-3.5 text-sm font-extrabold text-pine-900 shadow-press transition-all hover:bg-honey-hover active:translate-y-[3px] active:shadow-none sm:flex-none sm:text-base"
            >
              {isLast ? '開始使用' : '下一步'}
              {!isLast && <SvgIcon size={16} strokeWidth={2.2}>{Icon.arrowRight}</SvgIcon>}
            </button>
          </div>
        </div>

      </div>
    </div>
  )
}
