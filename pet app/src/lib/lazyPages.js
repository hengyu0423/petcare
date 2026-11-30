// 路由頁面按需載入：每一頁各自成一個檔案，進到那一頁才下載。
// - Pages：給 <Route> 用的 lazy 元件
// - prefetchPages：登入後在瀏覽器空閒時，一個一個把其他頁面先抓下來，
//   所以切換頁面幾乎是即時的，也讓 Service Worker 能快取起來（離線也打得開）
import { lazy } from 'react'

const loaders = {
  login: () => import('../pages/LoginPage'),
  register: () => import('../pages/RegisterPage'),
  dashboard: () => import('../pages/DashboardPage'),
  pets: () => import('../pages/PetsPage'),
  petDetail: () => import('../pages/PetDetailPage'),
  expenses: () => import('../pages/ExpensesPage'),
  expenseReport: () => import('../pages/ExpenseReportPage'),
  healthConsult: () => import('../pages/HealthConsultPage'),
  diet: () => import('../pages/DietPage'),
  foodDatabase: () => import('../pages/FoodDatabasePage'),
  community: () => import('../pages/CommunityPage'),
  weeklyReport: () => import('../pages/WeeklyReportPage'),
  petCam: () => import('../pages/petCam')
}

export const Pages = Object.fromEntries(
  Object.entries(loaders).map(([key, load]) => [key, lazy(load)])
)

// 登入後預取的順序：由常用到少用（首頁一定已經載入了，所以不在清單裡）
export const APP_PAGES = [
  'pets', 'diet', 'healthConsult', 'petCam', 'expenses',
  'weeklyReport', 'community', 'petDetail', 'foodDatabase', 'expenseReport'
]

// 省流量模式或 2G 網路就不預取，用到再下載
function shouldSkipPrefetch() {
  const conn = typeof navigator !== 'undefined' ? navigator.connection : null
  if (!conn) return false
  return Boolean(conn.saveData) || /^(slow-)?2g$/.test(conn.effectiveType || '')
}

// 回傳「取消」函式。一次只抓一個，且只在瀏覽器空閒時抓，不跟使用者的操作搶頻寬。
export function prefetchPages(keys = APP_PAGES) {
  if (shouldSkipPrefetch()) return () => {}

  const idle = window.requestIdleCallback || (cb => setTimeout(cb, 1500))
  const cancelIdle = window.cancelIdleCallback || clearTimeout

  let cancelled = false
  let handle
  let index = 0

  const next = () => {
    if (cancelled || index >= keys.length) return
    const load = loaders[keys[index++]]
    if (load) load().catch(() => {}) // 預取失敗不影響使用，真的進到那頁會再試一次
    handle = idle(next, { timeout: 4000 })
  }

  handle = idle(next, { timeout: 4000 })
  return () => {
    cancelled = true
    cancelIdle(handle)
  }
}
