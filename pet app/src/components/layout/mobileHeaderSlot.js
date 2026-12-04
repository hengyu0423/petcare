import { createContext, useContext } from 'react'

/**
 * 手機頂欄槽位：
 * 頁面可以把「寵物切換鈕」註冊進 Layout 的手機 header（取代品牌 Logo 位置），
 * 頁面離開時自動取消註冊，header 恢復顯示 Logo。電腦版不受影響。
 */
export const MobileHeaderSlotContext = createContext({ setPetPicker: () => {} })

export function useMobileHeaderSlot() {
  return useContext(MobileHeaderSlotContext)
}
