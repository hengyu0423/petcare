import { useEffect } from 'react'
import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useAuthStore } from './store/authStore'
import Layout from './components/layout/Layout'
import RouteBoundary from './components/ui/RouteBoundary'
import { Pages, prefetchPages } from './lib/lazyPages'

function PrivateRoute({ children }) {
  const token = useAuthStore(s => s.token)
  return token ? children : <Navigate to="/login" replace />
}

export default function App() {
  const token = useAuthStore(s => s.token)
  const { pathname } = useLocation()

  // 登入後，瀏覽器空閒時把其他頁面先抓下來（切換頁面就不用再等）
  useEffect(() => (token ? prefetchPages() : undefined), [token])

  return (
    <RouteBoundary fullScreen resetKey={pathname}>
    <Routes>
      <Route path="/login" element={<Pages.login />} />
      <Route path="/register" element={<Pages.register />} />

      <Route
        path="/"
        element={
          <PrivateRoute>
            <Layout />
          </PrivateRoute>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />

        <Route path="dashboard" element={<Pages.dashboard />} />
        <Route path="pets" element={<Pages.pets />} />
        <Route path="pets/:id" element={<Pages.petDetail />} />
        <Route path="expenses" element={<Pages.expenses />} />
        <Route path="expense-report" element={<Pages.expenseReport />} />
        <Route path="health-consult" element={<Pages.healthConsult />} />
        <Route path="diet" element={<Pages.diet />} />
        <Route path="food-database" element={<Pages.foodDatabase />} />
        <Route path="community" element={<Pages.community />} />
        <Route path="weekly-report" element={<Pages.weeklyReport />} />
        <Route path="pet-cam" element={<Pages.petCam />} />
        <Route path="pet-emotion" element={<Navigate to="/health-consult?view=emotion" replace />} />

      </Route>
    </Routes>
    </RouteBoundary>
  )
}