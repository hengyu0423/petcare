import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMobileHeaderSlot } from './mobileHeaderSlot'

const MOBILE_QUERY = '(max-width: 767.98px)'

/** 手機窄螢幕時把抽屜 portal 到 body：避免頁面入場動畫的 transform 成為 fixed 的包含塊 */
function useIsMobileViewport() {
  const [isMobile, setIsMobile] = useState(() => window.matchMedia(MOBILE_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY)
    const onChange = e => setIsMobile(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return isMobile
}

/**
 * 寵物選擇欄
 * - 手機／平板（< lg）：從左側滑出的抽屜（portal 到 body，position: fixed 不受祖先動畫影響）
 * - 電腦（>= lg）：維持原本固定在左邊的欄位
 */
export function PetDrawer({ open, onClose, widthClass = 'md:w-56', children }) {
  const isMobile = useIsMobileViewport()
  useEffect(() => {
    if (!open) return
    const onKey = e => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const content = (
    <>
      {/* 半透明遮罩，點一下關閉 */}
      <div
        onClick={onClose}
        aria-hidden="true"
        className={`fixed inset-0 z-40 bg-pine-900/35 transition-opacity duration-200 md:hidden ${
          open ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />

      <aside
        className={`
          fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-sand bg-plate
          transition-transform duration-200 ease-out
          pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]
          ${open ? 'translate-x-0 shadow-[0_30px_60px_-30px_rgba(87,54,17,0.55)]' : '-translate-x-full'}
          md:static md:z-auto ${widthClass} md:translate-x-0 md:shadow-none md:pt-0 md:pb-0 md:shrink-0
        `}
      >
        {/* 手機上的關閉鈕 */}
        <button
          onClick={onClose}
          aria-label="關閉寵物選單"
          className="absolute right-3 top-3 z-10 rounded-lg p-2 text-ink-soft transition-colors hover:bg-warm md:hidden"
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
        {children}
      </aside>
    </>
  )

  return isMobile ? createPortal(content, document.body) : content
}

/**
 * 手機上的寵物切換鈕：
 * 不再在頁面內渲染第二列，而是註冊到 Layout 的手機頂欄（單一頂欄）。
 * icon 可傳 React 節點（例如 <PetIcon />）；沒傳時退回 emoji；沒有寵物時顯示爪印 + 選擇寵物。
 * sub 有值時在膠囊內名字下方顯示一行小字（品種／體重／年齡等）。
 * trailing 可傳一個小節點（例如清除紀錄圖示鈕），顯示在膠囊右側。
 */
export function PetPickerBar({ emoji, icon, name, sub, onOpen, trailing }) {
  const { setPetPicker } = useMobileHeaderSlot()

  useEffect(() => {
    const picker = (
      <span className="flex min-w-0 flex-1 items-center gap-1">
        <button
          onClick={onOpen}
          aria-label={name ? '切換寵物' : '選擇寵物'}
          aria-haspopup="dialog"
          className="group flex h-10 min-w-0 flex-1 items-center px-1 text-left"
        >
          {name ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-2 rounded-full border border-pine-700/25 bg-warm py-1 pl-2 pr-2.5 transition-colors group-hover:bg-warm-deep group-active:scale-[0.98]">
              {icon || <span className="text-xl leading-none">{emoji}</span>}
              <span className="min-w-0">
                <span className="block truncate text-[15px] font-extrabold leading-tight text-pine-900">{name}</span>
                {sub && (
                  <span className="block truncate text-[10px] font-semibold leading-tight text-pine-700/80">{sub}</span>
                )}
              </span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-pine-700">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </span>
          ) : (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border border-pine-700/30 bg-warm px-3 py-1.5 text-[13px] font-extrabold text-pine-800 transition-colors group-hover:bg-warm-deep group-active:scale-[0.98]">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" className="shrink-0">
                <ellipse cx="7.6" cy="10" rx="1.9" ry="2.4" />
                <ellipse cx="12" cy="7.6" rx="1.9" ry="2.4" />
                <ellipse cx="16.4" cy="10" rx="1.9" ry="2.4" />
                <ellipse cx="19.4" cy="14" rx="1.8" ry="2.2" />
                <path d="M12.2 12.4c2.6 0 4.8 2 4.8 4.2 0 1.9-1.7 2.9-4.8 2.9s-4.8-1-4.8-2.9c0-2.2 2.2-4.2 4.8-4.2Z" />
              </svg>
              <span className="truncate">選擇寵物</span>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-pine-600">
                <path d="M6 9l6 6 6-6" />
              </svg>
            </span>
          )}
        </button>
        {trailing}
      </span>
    )
    setPetPicker(picker)
    return () => setPetPicker(null)
  }, [emoji, icon, name, sub, onOpen, trailing, setPetPicker])

  return null
}
