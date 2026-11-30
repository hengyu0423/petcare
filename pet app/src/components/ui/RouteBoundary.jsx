import { Component, Suspense } from 'react'
import EmptyState from './EmptyState'
import LoadingState from './LoadingState'

// 路由邊界：頁面載入中顯示像素小助理；載入失敗（斷網、網站剛更新）或頁面出錯時，
// 顯示友善的提示和「重新整理」，不再整頁白屏。
//   <RouteBoundary resetKey={pathname}>…</RouteBoundary>
//   - resetKey 改變（切換頁面）時，會自動清掉上一次的錯誤
//   - fullScreen：登入/註冊這種沒有側邊欄的頁面用

const CHUNK_ERROR = /dynamically imported module|importing a module script failed|failed to fetch dynamically|loading chunk|loading css chunk/i

class ErrorBoundary extends Component {
  state = { error: null }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error) {
    console.error('[RouteBoundary]', error)
  }

  componentDidUpdate(prev) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children

    const isChunk = CHUNK_ERROR.test(String(error?.message || error))
    return (
      <div className={this.props.fullScreen ? 'flex min-h-screen items-center justify-center bg-paper p-6' : 'p-6'}>
        <EmptyState
          className="mx-auto max-w-md"
          icon="bell"
          title={isChunk ? '頁面載入失敗' : '這一頁出了點問題'}
          desc={
            isChunk
              ? '可能是網路不穩，或網站剛更新過。重新整理一下就會好。'
              : '重新整理一下試試；如果一直發生，請告訴我們。'
          }
          action={{ label: '重新整理', onClick: () => window.location.reload() }}
        />
      </div>
    )
  }
}

export default function RouteBoundary({ children, resetKey, fullScreen = false, label = '載入頁面中…' }) {
  return (
    <ErrorBoundary resetKey={resetKey} fullScreen={fullScreen}>
      <Suspense
        fallback={
          fullScreen ? (
            <div className="flex min-h-screen items-center justify-center bg-paper">
              <LoadingState label={label} />
            </div>
          ) : (
            <LoadingState label={label} className="py-32" />
          )
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  )
}
