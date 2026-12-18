import {
  ArrowLeft,
  BookOpen,
  ChartNoAxesColumnIncreasing,
  ClipboardList,
  Flower2,
  House,
  LogOut,
  Package,
  Settings,
} from 'lucide-react'
import { useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom'
import ShopSettingsModal from './ShopSettingsModal'

interface LayoutProps {
  onSignOut?: () => Promise<void>
  isSigningOut?: boolean
  signOutError?: string | null
}

const navigationItems = [
  { label: 'Home', path: '/', icon: House },
  { label: 'Orders', path: '/orders', icon: ClipboardList },
  { label: 'Stocks', path: '/stocks', icon: Package },
  { label: 'Recipes', path: '/recipes', icon: BookOpen },
  { label: 'Reports', path: '/reports', icon: ChartNoAxesColumnIncreasing },
]

function Layout({
  onSignOut,
  isSigningOut = false,
  signOutError,
}: LayoutProps) {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
  const { pathname } = useLocation()
  const isOrderDetails = /^\/orders\/[^/]+$/.test(pathname)
  const hasFloatingSearch =
    pathname === '/orders' || pathname === '/stocks' || pathname === '/recipes'
  const pageTitle = navigationItems.find((item) => item.path === pathname)?.label
    ?? (isOrderDetails ? 'Orders' : 'Home')

  return (
    <div className="min-h-dvh w-full bg-white text-[#33262a] md:bg-[#FDF4F5]">
      <div
        className={`relative min-h-dvh w-full ${
          isOrderDetails
            ? 'pb-[calc(128px+env(safe-area-inset-bottom))]'
            : 'pb-[calc(84px+env(safe-area-inset-bottom))]'
        } md:pb-12`}
      >
        <header className="bg-[#A92F35] bg-[url('/header-bg.png')] bg-cover bg-center text-white shadow-sm md:hidden">
          <div
            className={`flex items-center justify-between gap-3 px-4 pt-[calc(1rem+env(safe-area-inset-top))] ${
              hasFloatingSearch ? 'pb-10' : 'pb-5'
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {isOrderDetails && (
                <Link
                  to="/orders"
                  aria-label="Back to orders"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <ArrowLeft aria-hidden="true" size={19} strokeWidth={2} />
                </Link>
              )}
              <div className="min-w-0">
                <span className="block text-[9px] font-semibold uppercase tracking-[0.22em] text-white/80">
                  Bloomed
                </span>
                <h1 className="truncate font-serif text-[22px] font-semibold leading-tight tracking-wide">
                  {isOrderDetails ? 'Order Details' : pageTitle.toUpperCase()}
                </h1>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                aria-label="Shop settings"
                title="Shop & GCash settings"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/25 bg-white/15 text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <Settings aria-hidden="true" size={16} strokeWidth={2} />
              </button>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  disabled={isSigningOut}
                  aria-label={isSigningOut ? 'Logging out' : 'Log out'}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-white/25 bg-white/15 px-3 text-xs font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
                >
                  <LogOut aria-hidden="true" size={14} strokeWidth={2} />
                  <span>{isSigningOut ? 'Logging out…' : 'Log out'}</span>
                </button>
              )}
            </div>
          </div>
        </header>

        <div className="sticky top-0 z-20 hidden border-b border-[#F2D2D5] bg-white/95 backdrop-blur-sm md:block">
          <div className="mx-auto flex h-16 max-w-[1160px] items-center justify-between gap-4 px-6 lg:px-8">
            <Link
              to="/"
              className="flex shrink-0 items-center gap-2.5 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61]"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#F2D2D5] text-[#A92F35]">
                <Flower2 aria-hidden="true" size={20} strokeWidth={1.9} />
              </span>
              <span>
                <span className="block font-serif text-lg font-semibold leading-none text-[#A92F35]">
                  Bloomed
                </span>
                <span className="mt-1 block text-[10px] font-semibold uppercase tracking-[0.16em] text-[#9e6d75]">
                  KCLN Flower Shop
                </span>
              </span>
            </Link>

            <nav aria-label="Main navigation" className="flex items-center gap-1.5">
              {navigationItems.map(({ label, path, icon: Icon }) => (
                <NavLink
                  key={path}
                  to={path}
                  end={path === '/'}
                  className={({ isActive }) =>
                    `inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61] lg:px-4 lg:text-sm ${
                      isActive
                        ? 'bg-[#A92F35] text-white shadow-sm'
                        : 'text-[#6f6468] hover:bg-[#FDF4F5] hover:text-[#33262a]'
                    }`
                  }
                >
                  <Icon aria-hidden="true" size={17} strokeWidth={1.9} />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => setIsSettingsOpen(true)}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#F2D2D5] bg-white px-3.5 py-2 text-xs font-semibold text-[#6f6468] transition-colors hover:bg-[#FDF4F5] hover:text-[#A92F35] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61]"
              >
                <Settings aria-hidden="true" size={15} strokeWidth={2} />
                <span>Settings</span>
              </button>
              {onSignOut && (
                <button
                  type="button"
                  onClick={onSignOut}
                  disabled={isSigningOut}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#F2D2D5] bg-[#FDF4F5] px-3.5 py-2 text-xs font-semibold text-[#A92F35] transition-colors hover:bg-[#F2D2D5] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61] disabled:cursor-wait disabled:opacity-60"
                >
                  <LogOut aria-hidden="true" size={15} strokeWidth={2} />
                  <span>{isSigningOut ? 'Logging out…' : 'Log out'}</span>
                </button>
              )}
            </div>
          </div>
        </div>

        <header className="hidden bg-[#A92F35] bg-[url('/header-bg.png')] bg-cover bg-center text-white shadow-sm md:block">
          <div
            className={`mx-auto flex max-w-[1120px] items-center justify-between gap-4 px-8 lg:px-10 ${
              hasFloatingSearch ? 'pb-10 pt-6' : 'py-6'
            }`}
          >
            {isOrderDetails ? (
              <div className="flex items-center gap-3">
                <Link
                  to="/orders"
                  className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  <ArrowLeft aria-hidden="true" size={15} strokeWidth={2} />
                  <span>Back to Orders</span>
                </Link>
                <h1 className="font-serif text-2xl font-semibold tracking-wide">
                  Order Details
                </h1>
              </div>
            ) : (
              <h1 className="font-serif text-2xl font-semibold uppercase tracking-wide">
                {pageTitle}
              </h1>
            )}
            <span className="text-xs font-semibold tracking-[0.22em] text-white/85">
              BLOOMED
            </span>
          </div>
        </header>

        {signOutError && (
          <p
            role="alert"
            className="mx-auto max-w-[1120px] px-5 pt-3 text-xs text-[#8E2429] md:px-8 lg:px-10"
          >
            Unable to sign out: {signOutError}
          </p>
        )}

        <nav
          aria-label="Mobile navigation"
          className="fixed inset-x-0 bottom-0 z-10 w-full border-t border-[#F2D2D5] bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
        >
          <div className="flex h-[82px] items-center justify-around px-1">
            {navigationItems.map(({ label, path, icon: Icon }) => (
              <NavLink
                key={path}
                to={path}
                end={path === '/'}
                className={({ isActive }) =>
                  `flex h-[56px] w-[62px] flex-col items-center justify-center gap-1 rounded-xl text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#D35B61] ${
                    isActive
                      ? 'bg-[#A92F35] text-white'
                      : 'text-[#6f6468] hover:bg-[#FDF4F5]'
                  }`
                }
              >
                <Icon aria-hidden="true" size={22} strokeWidth={1.9} />
                <span>{label}</span>
              </NavLink>
            ))}
          </div>
        </nav>

        <main className="mx-auto w-full">
          <Outlet />
        </main>
      </div>
      {isSettingsOpen && (
        <ShopSettingsModal onClose={() => setIsSettingsOpen(false)} />
      )}
    </div>
  )
}

export default Layout
