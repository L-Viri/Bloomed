import { ChevronRight } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  getInventoryItems,
  getOrders,
  type InventoryListItem,
  type OrderRecord,
} from '../services/flowerShopService'
import { formatPhilippineDateKey, parseOrderNotes } from '../utils/orderPresentation'

interface DashboardAction {
  label: string
  badge: string
  tone: 'amber' | 'red'
  href: string
}

interface DashboardData {
  todayKey: string
  todayOrderCount: number
  readyOrderCount: number
  todayRevenue: number
  actions: DashboardAction[]
  assembleOrders: OrderRecord[]
  confirmedOrderCount: number
}

function parsePhilippineDate(value: string): Date {
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(value)
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00`
    : value.includes('T') ? value : value.replace(' ', 'T')
  return new Date(hasTimezone ? normalized : `${normalized}+08:00`)
}

function getOrderScheduleDate(order: OrderRecord): Date | null {
  const fulfillmentDate = order.fulfillment?.fulfillment_date
  if (fulfillmentDate) {
    const date = parsePhilippineDate(fulfillmentDate)
    return Number.isFinite(date.getTime()) ? date : null
  }
  const notesDate = parseOrderNotes(order).scheduledAt
  if (notesDate) {
    const date = parsePhilippineDate(notesDate)
    if (Number.isFinite(date.getTime())) return date
  }
  const orderDate = parsePhilippineDate(order.order.order_date)
  return Number.isFinite(orderDate.getTime()) ? orderDate : null
}

function getOrderDateKey(order: OrderRecord): string {
  const date = getOrderScheduleDate(order)
  return date ? formatPhilippineDateKey(date) : ''
}

function formatCurrency(amount: number): string {
  return `₱${new Intl.NumberFormat('en-PH', {
    maximumFractionDigits: 0,
  }).format(amount)}`
}

function formatOrderTime(order: OrderRecord): string {
  const date = getOrderScheduleDate(order)
  return date
    ? new Intl.DateTimeFormat('en-PH', {
      timeZone: 'Asia/Manila',
      hour: 'numeric',
      minute: '2-digit',
    }).format(date)
    : 'Time unavailable'
}

function formatOrderScheduleLabel(order: OrderRecord, todayKey: string): string {
  const dateKey = getOrderDateKey(order)
  if (!dateKey) return 'Date unavailable'
  if (dateKey < todayKey) return 'Overdue'
  if (dateKey === todayKey) return 'Today'
  const date = getOrderScheduleDate(order)
  return date
    ? new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      month: 'short',
      day: 'numeric',
    }).format(date)
    : 'Date unavailable'
}

function getOrdersDeepLink(orders: OrderRecord[], todayKey: string): string {
  if (orders.length === 1) return `/orders/${orders[0].order.order_id}`
  const hasDueOrder = orders.some((order) => {
    const dateKey = getOrderDateKey(order)
    return dateKey !== '' && dateKey <= todayKey
  })
  return `/orders?status=Pending${hasDueOrder ? '' : '&tab=upcoming'}`
}

function getDashboardData(
  orders: OrderRecord[],
  inventory: InventoryListItem[],
  todayKey: string,
): DashboardData {
  const todayOrders = orders.filter((order) => {
    return getOrderDateKey(order) === todayKey
      && order.order.order_status.trim().toLowerCase() !== 'rejected'
  })
  const pendingOrders = orders.filter(
    (order) => order.order.order_status.trim().toLowerCase() === 'pending payment',
  )
  const unavailableOrders = pendingOrders.filter((order) => !order.stock.available)
  const lowStockItems = inventory.filter(
    (item) => item.quantity_available <= item.reorder_level,
  )
  const deliveredTodayRevenue = orders
    .filter((order) => {
      if (order.order.order_status.trim().toLowerCase() !== 'delivered') return false
      const revenueDate = order.order.delivered_at
        ? new Date(order.order.delivered_at)
        : getOrderScheduleDate(order)
      return revenueDate
        && Number.isFinite(revenueDate.getTime())
        && formatPhilippineDateKey(revenueDate) === todayKey
    })
    .reduce((total, order) => total + order.order.total_amount, 0)
  const confirmedOrders = orders
    .filter((order) => order.order.order_status.trim().toLowerCase() === 'confirmed')
    .sort((first, second) => {
      return (getOrderScheduleDate(first)?.getTime() ?? Number.POSITIVE_INFINITY)
        - (getOrderScheduleDate(second)?.getTime() ?? Number.POSITIVE_INFINITY)
    })
  const actions: DashboardAction[] = []

  if (pendingOrders.length > 0) {
    actions.push({
      label: `${pendingOrders.length} Pending Payment ${pendingOrders.length === 1 ? 'Verification' : 'Verifications'}`,
      badge: '24h Window',
      tone: 'amber',
      href: getOrdersDeepLink(pendingOrders, todayKey),
    })
  }
  if (unavailableOrders.length > 0) {
    actions.push({
      label: `${unavailableOrders.length} Order${unavailableOrders.length === 1 ? '' : 's'} Stock Unavailable`,
      badge: 'Low Stock',
      tone: 'red',
      href: getOrdersDeepLink(unavailableOrders, todayKey),
    })
  }
  if (lowStockItems.length > 0) {
    actions.push({
      label: `${lowStockItems.length} Low-Stock Item${lowStockItems.length === 1 ? '' : 's'}`,
      badge: 'Restock',
      tone: 'red',
      href: lowStockItems.length === 1
        ? `/stocks?item=${lowStockItems[0].inventory_item_id}`
        : '/stocks',
    })
  }

  return {
    todayKey,
    todayOrderCount: todayOrders.length,
    readyOrderCount: todayOrders.filter(
      (order) => order.order.order_status.trim().toLowerCase() === 'ready',
    ).length,
    todayRevenue: deliveredTodayRevenue,
    actions,
    assembleOrders: confirmedOrders.slice(0, 3),
    confirmedOrderCount: confirmedOrders.length,
  }
}

function HomePage() {
  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([getOrders(), getInventoryItems()])
      .then(([orders, inventory]) => {
        if (!active) return
        const todayKey = new Date().toLocaleDateString('en-CA', {
          timeZone: 'Asia/Manila',
        })
        setDashboardData(getDashboardData(orders, inventory, todayKey))
        setLoadError('')
      })
      .catch((loadError: unknown) => {
        if (active) {
          setLoadError(
            loadError instanceof Error ? loadError.message : 'Could not load dashboard data.',
          )
        }
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  const assembleOrders = dashboardData?.assembleOrders ?? []
  const confirmedOrderCount = dashboardData?.confirmedOrderCount ?? 0

  return (
    <div className="mx-auto grid w-full max-w-[1120px] grid-cols-1 gap-5 px-4 pb-8 pt-4 sm:px-6 md:gap-6 md:px-8 md:pt-7 lg:grid-cols-[minmax(0,1.2fr)_minmax(340px,0.8fr)] lg:px-10 lg:pt-9">
      <section
        aria-label="Today's overview"
        className="grid grid-cols-2 gap-3.5 sm:gap-5 lg:col-span-2 lg:gap-6"
      >
        <article className="min-h-[116px] rounded-[18px] border border-[#F2D2D5] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:min-h-[142px] sm:px-5 sm:py-5">
          <p className="text-xs text-[#6f6468] sm:text-sm">Today&apos;s Orders</p>
          <p className="mt-1 text-[30px] font-bold leading-9 sm:mt-2 sm:text-[38px] sm:leading-[44px]">
            {isLoading ? '…' : dashboardData ? dashboardData.todayOrderCount : '—'}
          </p>
          <span className="mt-1 inline-flex rounded-full bg-[#fcebed] px-2 py-1 text-[9px] font-medium text-[#8E2429] sm:text-[10px] md:text-[11px]">
            {isLoading ? 'Loading…' : dashboardData ? `${dashboardData.readyOrderCount} Ready` : 'Unavailable'}
          </span>
        </article>
        <article className="min-h-[116px] rounded-[18px] border border-[#F2D2D5] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:min-h-[142px] sm:px-5 sm:py-5">
          <p className="text-xs text-[#6f6468] sm:text-sm">Today&apos;s Revenue</p>
          <p className="mt-1 text-[29px] font-bold leading-9 sm:mt-2 sm:text-[38px] sm:leading-[44px]">
            {isLoading
              ? '…'
              : dashboardData
                ? formatCurrency(dashboardData.todayRevenue)
                : '—'}
          </p>
          <span className="mt-1 inline-flex rounded-full bg-[#fcebed] px-2 py-1 text-[9px] font-medium text-[#8E2429] sm:text-[10px] md:text-[11px]">
            {isLoading ? 'Loading…' : dashboardData ? 'Fulfilled' : 'Unavailable'}
          </span>
        </article>
      </section>

      <section aria-labelledby="action-required-heading" className="lg:pt-1">
        <h2
          id="action-required-heading"
          className="mb-2 text-[15px] font-semibold text-[#33262a] sm:mb-3 sm:text-base"
        >
          Action Required
        </h2>
        {loadError && (
          <p role="alert" className="mb-2 text-[10px] text-[#b42318]">
            {loadError}
          </p>
        )}
        <div className="divide-y divide-[#eadfe0] rounded-[18px] border border-[#F2D2D5] bg-white px-3.5 shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:px-5">
          {isLoading ? (
            <p className="py-4 text-center text-[11px] text-[#6f6468]">Loading dashboard…</p>
          ) : loadError ? (
            <p className="py-4 text-center text-[11px] text-[#6f6468]">Dashboard data unavailable.</p>
          ) : dashboardData?.actions.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-[#6f6468]">No action required right now.</p>
          ) : (
            (dashboardData?.actions ?? []).map(({ label, badge, tone, href }) => (
              <Link
                key={label}
                to={href}
                className="mx-[-0.875rem] flex min-h-[51px] cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-[11px] transition-colors hover:bg-[#fff8f8] active:bg-[#fcebed] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#cf454b] sm:mx-[-1.25rem] sm:min-h-[64px] sm:px-5 sm:text-sm"
              >
                <span>{label}</span>
                <span className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`rounded-full px-2 py-1 text-[9px] font-medium md:text-[11px] ${
                      tone === 'amber'
                        ? 'bg-[#fff3df] text-[#8e5c25]'
                        : 'bg-[#fcebed] text-[#8E2429]'
                    }`}
                  >
                    {badge}
                  </span>
                  <ChevronRight size={14} aria-hidden="true" className="text-[#93858a]" />
                </span>
              </Link>
            ))
          )}
        </div>
      </section>

      <section aria-labelledby="next-to-assemble-heading">
        <div className="mb-2 flex items-center justify-between sm:mb-3">
          <h2
            id="next-to-assemble-heading"
            className="text-[15px] font-semibold text-[#33262a] sm:text-base"
          >
            Next to Assemble
          </h2>
          <Link
            to={confirmedOrderCount > 3 ? '/orders?status=Confirmed&tab=all' : '/orders'}
            className="text-[11px] text-[#6f6468] hover:text-[#A92F35] sm:text-xs"
          >
            {confirmedOrderCount > 3 ? `View All (${confirmedOrderCount})` : 'View All'}
          </Link>
        </div>
        {isLoading ? (
          <div className="rounded-[13px] border border-[#F2D2D5] bg-white px-3.5 py-6 text-center text-xs text-[#6f6468] shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:px-5">
            Loading orders…
          </div>
        ) : loadError ? (
          <div className="rounded-[13px] border border-[#F2D2D5] bg-white px-3.5 py-6 text-center text-xs text-[#6f6468] shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:px-5">
            Order data unavailable.
          </div>
        ) : confirmedOrderCount === 0 ? (
          <div className="rounded-[13px] border border-[#F2D2D5] bg-white px-3.5 py-6 text-center text-xs text-[#6f6468] shadow-[0_2px_8px_rgba(74,21,32,0.08)] sm:px-5">
            No orders waiting to be assembled.
          </div>
        ) : (
          <div className="space-y-3">
            {assembleOrders.map((order) => (
              <Link
                key={order.order.order_id}
                to={`/orders/${order.order.order_id}`}
                aria-label={`View ${order.order_number}, ${order.customer_name} details`}
                className="block cursor-pointer rounded-[13px] border border-[#F2D2D5] bg-white px-3.5 py-3 text-inherit no-underline shadow-[0_2px_8px_rgba(74,21,32,0.08)] transition-colors hover:bg-[#fff8f8] active:bg-[#fcebed] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cf454b] sm:px-5 sm:py-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <p className="min-w-0 pt-1 text-[13px] font-semibold sm:text-sm">
                    <span className="mr-1.5 text-[11px] text-[#6f6468]">
                      {order.order_number}
                    </span>
                    {order.customer_name}
                  </p>
                  <p className="shrink-0 text-right text-[11px] leading-4 sm:text-xs">
                    <span className="block font-semibold">
                      {formatOrderScheduleLabel(order, dashboardData?.todayKey ?? '')} · {formatOrderTime(order)}
                    </span>
                    {order.fulfillment?.fulfillment_type ?? parseOrderNotes(order).fulfillmentType ?? 'Delivery'}
                  </p>
                </div>
                <div className="my-1 border-t border-[#eadfe0]" />
                <ul className="text-[11px] leading-4 text-[#6f6468] sm:text-xs">
                  {order.items.map((item) => (
                    <li key={item.order_item_id}>
                      {item.quantity}x&nbsp; {item.product_name}
                    </li>
                  ))}
                </ul>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className={`rounded-full px-2 py-1 text-[8px] font-medium md:text-[11px] ${
                    order.stock.available
                      ? 'bg-[#fcebed] text-[#8E2429]'
                      : 'bg-[#fff3df] text-[#8e5c25]'
                  }`}>
                    {order.stock.available ? 'Stock Available' : 'Stock Unavailable'}
                  </span>
                  <span className="rounded-full bg-[#fff3df] px-2 py-1 text-[8px] font-medium text-[#8e5c25] md:text-[11px]">
                    {order.order.order_status}
                  </span>
                  <span className="ml-auto text-[9px] text-[#93858a] hover:text-[#A92F35] md:text-[11px]">
                    Details
                  </span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}

export default HomePage
