import { Suspense, lazy, useEffect, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import type { Session } from '@supabase/supabase-js'
import Layout from './components/Layout'
import { getSupabaseClient, isSupabaseConfigured } from './services/supabaseClient'

const HomePage = lazy(() => import('./pages/HomePage'))
const OrderDetailsPage = lazy(() => import('./pages/OrderDetailsPage'))
const OrdersPage = lazy(() => import('./pages/OrdersPage'))
const OwnerLoginPage = lazy(() => import('./pages/OwnerLoginPage'))
const RecipesPage = lazy(() => import('./pages/RecipesPage'))
const ReportsPage = lazy(() => import('./pages/ReportsPage'))
const StocksPage = lazy(() => import('./pages/StocksPage'))
const PublicOrderPage = lazy(() => import('./pages/PublicOrderPage'))

function PageLoader() {
  return (
    <div className="flex min-h-[50dvh] items-center justify-center px-6 text-sm text-[#667085]">
      Loading…
    </div>
  )
}

function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<PageLoader />}>
        <Routes>
          <Route path="/order" element={<PublicOrderPage />} />
          <Route path="/*" element={<DashboardApp />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}

function DashboardApp() {
  if (isSupabaseConfigured) {
    return <AuthenticatedApp />
  }

  return <DemoAuthenticatedApp />
}

function DemoAuthenticatedApp() {
  const location = useLocation()
  const navigate = useNavigate()
  const [isSignedIn, setIsSignedIn] = useState(true)

  if (!isSignedIn || location.pathname === '/login') {
    return (
      <OwnerLoginPage
        isDemoMode
        onDemoSignIn={() => {
          setIsSignedIn(true)
          navigate('/', { replace: true })
        }}
      />
    )
  }

  return (
    <AppRoutes
      onSignOut={async () => {
        setIsSignedIn(false)
        navigate('/login', { replace: true })
      }}
    />
  )
}

function AuthenticatedApp() {
  const [session, setSession] = useState<Session | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [authError, setAuthError] = useState<string | null>(null)
  const [isSigningOut, setIsSigningOut] = useState(false)

  useEffect(() => {
    let isMounted = true
    const supabase = getSupabaseClient()
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, nextSession) => {
      if (!isMounted) return
      setSession(nextSession)
      if (nextSession || event === 'SIGNED_OUT') setAuthError(null)
      setIsLoading(false)
      setIsSigningOut(false)
    })

    void supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!isMounted) return
        if (error) {
          setAuthError(error.message)
        } else {
          setSession(data.session)
        }
        setIsLoading(false)
      })
      .catch((error: unknown) => {
        if (!isMounted) return
        setAuthError(
          error instanceof Error ? error.message : 'Unable to restore your session.',
        )
        setIsLoading(false)
      })

    return () => {
      isMounted = false
      subscription.unsubscribe()
    }
  }, [])

  async function handleSignOut() {
    setIsSigningOut(true)
    setAuthError(null)
    try {
      const { error } = await getSupabaseClient().auth.signOut()
      if (error) {
        setAuthError(error.message)
      }
      setIsSigningOut(false)
    } catch (error: unknown) {
      setAuthError(
        error instanceof Error ? error.message : 'Unable to sign out. Please try again.',
      )
      setIsSigningOut(false)
    }
  }

  if (isLoading) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[#eafbf7] px-6 text-sm text-[#52625d]">
        Restoring your session…
      </div>
    )
  }

  if (!session) {
    return <OwnerLoginPage sessionError={authError} />
  }

  return (
    <AppRoutes
      onSignOut={handleSignOut}
      isSigningOut={isSigningOut}
      signOutError={authError}
    />
  )
}

function AppRoutes({
  onSignOut,
  isSigningOut,
  signOutError,
}: {
  onSignOut?: () => Promise<void>
  isSigningOut?: boolean
  signOutError?: string | null
} = {}) {
  return (
    <Routes>
      <Route
        element={
          <Layout
            onSignOut={onSignOut}
            isSigningOut={isSigningOut}
            signOutError={signOutError}
          />
        }
      >
        <Route path="/" element={<HomePage />} />
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/orders/:orderId" element={<OrderDetailsPage />} />
        <Route path="/stocks" element={<StocksPage />} />
        <Route path="/recipes" element={<RecipesPage />} />
        <Route path="/reports" element={<ReportsPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}

export default App
