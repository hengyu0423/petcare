// 新手導覽的完成狀態存在 localStorage，依使用者分開記，
// 同一台電腦換帳號登入時會各自看到一次。
const STORAGE_PREFIX = 'paw-onboarding-v1'

function storageKey(user) {
  const id = user?.id ?? user?.email ?? 'guest'
  return `${STORAGE_PREFIX}:${id}`
}

export function hasSeenOnboarding(user) {
  try {
    return localStorage.getItem(storageKey(user)) === 'done'
  } catch {
    return false
  }
}

export function markOnboardingSeen(user) {
  try {
    localStorage.setItem(storageKey(user), 'done')
  } catch {
    // 無痕模式或瀏覽器停用 storage 時就讓它每次登入都顯示，不影響使用
  }
}

// 之後如果導覽內容大幅改版，把版本號 +1，所有人就會再看一次。
export const ONBOARDING_VERSION = 1
