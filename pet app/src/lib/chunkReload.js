// 網站更新後，舊分頁還在找已被換掉的檔案（頁面是按需載入的）→ 載入失敗。
// 自動重新整理一次拿到新版；冷卻時間內不重複，避免無限重整。
export function installChunkReloadHandler({
  target = window,
  storage = window.sessionStorage,
  reload = () => window.location.reload(),
  now = () => Date.now(),
  cooldownMs = 10_000
} = {}) {
  const KEY = 'pawcare:reloaded-for-chunk'
  const onError = event => {
    event.preventDefault()
    let last = 0
    try { last = Number(storage.getItem(KEY) || 0) } catch { /* 無痕模式等情況：當作沒重整過 */ }
    if (now() - last > cooldownMs) {
      try { storage.setItem(KEY, String(now())) } catch { /* ignore */ }
      reload()
    }
  }
  target.addEventListener('vite:preloadError', onError)
  return () => target.removeEventListener('vite:preloadError', onError)
}
