import { useEffect, useState } from 'react'
import {
  getReportsData,
  type ReportPeriod,
  type ReportsData,
} from '../services/flowerShopService'

type ReportTab = 'revenue' | 'waste'

const periods: { value: ReportPeriod; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
]

function formatCurrency(amount: number): string {
  return `₱${new Intl.NumberFormat('en-PH', {
    maximumFractionDigits: 0,
  }).format(amount)}`
}

function formatDateRange(range: string): string {
  return range.replace('-', '–')
}

function parseSupabaseTimestampAsUtc(timestamp: string): Date {
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
  const isoTimestamp = timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T')
  return new Date(hasTimezone ? isoTimestamp : `${isoTimestamp}Z`)
}

function formatWasteQuantity(quantity: number, unit: string): string {
  const formattedQuantity = new Intl.NumberFormat('en-PH', {
    maximumFractionDigits: 2,
  }).format(quantity)
  const formattedUnit = quantity === 1 && unit.endsWith('s')
    ? unit.slice(0, -1)
    : unit
  return `${formattedQuantity} ${formattedUnit}`
}

function formatChartPointLabel(value: number): string {
  if (!value) return ''
  if (value < 1000) return formatCurrency(value)
  return `₱${(value / 1000).toFixed(1)}k`
}

function RevenueChart({
  chart,
  chartRange,
}: {
  chart: ReportsData['sales']['chart']
  chartRange: string
}) {
  const maxValue = Math.max(10000, ...chart.map((point) => point.value))
  const scaleMax = Math.ceil(maxValue / 5000) * 5000
  const middleValue = Math.round(scaleMax / 2)

  return (
    <section
      aria-labelledby="sales-revenue-heading"
      className="rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 pb-3 pt-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:p-5"
    >
      <div className="mb-4 flex items-center justify-between gap-2">
        <h2 id="sales-revenue-heading" className="text-[15px] font-semibold md:text-base">
          Sales &amp; Revenue
        </h2>
        <span className="text-[11px] text-[#667085] md:text-xs">{formatDateRange(chartRange)}</span>
      </div>

      <div
        role="img"
        aria-label={`Sales and revenue chart for ${chartRange}`}
        className="grid grid-cols-[36px_minmax(0,1fr)] md:grid-cols-[44px_minmax(0,1fr)]"
      >
        <div className="flex h-[154px] flex-col justify-between pb-0.5 text-[10px] text-[#667085] md:h-[220px] md:text-xs">
          <span>{scaleMax >= 1000 ? `₱${scaleMax / 1000}k` : formatCurrency(scaleMax)}</span>
          <span>{middleValue >= 1000 ? `₱${middleValue / 1000}k` : formatCurrency(middleValue)}</span>
          <span>₱0</span>
        </div>
        <div className="relative border-b border-t border-[#e2e7e5]">
          <div className="absolute inset-x-0 top-1/2 border-t border-[#e2e7e5]" />
          <div
            className="relative grid h-full gap-1"
            style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}
          >
            {chart.map((point) => {
              const barHeight = Math.max((point.value / scaleMax) * 100, point.value ? 2 : 0)
              const isHighBar = barHeight >= 85
              const labelTop = isHighBar
                ? Math.min(100 - barHeight + 4, 85)
                : Math.max(0, 100 - barHeight - 13)
              return (
                <div key={point.label} className="relative flex h-full flex-col justify-end">
                  <div className="absolute inset-x-2.5 bottom-0 top-0 rounded-t-md bg-[#dcfce7]" />
                  <span
                    className={`absolute z-[2] w-full truncate text-center text-[9px] font-medium md:text-[10px] ${
                      isHighBar ? 'text-white' : 'text-[#17392d]'
                    }`}
                    style={{ top: `${labelTop}%` }}
                  >
                    {formatChartPointLabel(point.value)}
                  </span>
                  <div
                    className="absolute inset-x-2.5 bottom-0 z-[1] rounded-t-md bg-[#123a2a]"
                    style={{ height: `${barHeight}%` }}
                    title={`${point.label}: ${formatCurrency(point.value)}`}
                  />
                </div>
              )
            })}
          </div>
        </div>
      </div>
      <div
        className="ml-[36px] mt-1 grid gap-1 text-center text-[10px] text-[#667085] md:ml-[44px] md:mt-2 md:text-xs"
        style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}
      >
        {chart.map((point) => <span key={point.label}>{point.label}</span>)}
      </div>
    </section>
  )
}

function ReportsPage() {
  const [tab, setTab] = useState<ReportTab>('revenue')
  const [period, setPeriod] = useState<ReportPeriod>('week')
  const [report, setReport] = useState<ReportsData | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    void getReportsData(period)
      .then((data) => {
        if (active) {
          setReport(data)
          setError('')
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Could not load reports.')
        }
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [period])

  const sales = report?.sales
  const waste = report?.waste

  return (
    <div className="mx-auto w-full max-w-[1120px] space-y-4 px-4 pb-6 pt-3 md:space-y-5 md:px-8 md:pb-10 md:pt-7 lg:px-10">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div
          role="tablist"
          aria-label="Report type"
          className="grid h-[32px] grid-cols-2 rounded-[11px] bg-[#e2e6ea] p-[3px] md:h-[38px] md:w-[320px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'revenue'}
            onClick={() => setTab('revenue')}
            className={`rounded-[9px] text-[11px] font-semibold md:text-xs ${
              tab === 'revenue' ? 'bg-white text-[#17392d] shadow-sm' : 'text-[#667085]'
            }`}
          >
            Revenue Report
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'waste'}
            onClick={() => setTab('waste')}
            className={`rounded-[9px] text-[11px] font-medium md:text-xs ${
              tab === 'waste' ? 'bg-white text-[#17392d] shadow-sm' : 'text-[#667085]'
            }`}
          >
            Waste Report
          </button>
        </div>

        <div className="grid grid-cols-3 gap-2 md:flex md:items-center">
          {periods.map(({ value, label }) => (
            <button
              key={value}
              type="button"
              aria-pressed={period === value}
              onClick={() => {
                if (value !== period) {
                  setIsLoading(true)
                  setPeriod(value)
                }
              }}
              className={`h-[32px] rounded-full border text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cf454b] md:h-[36px] md:px-4 md:text-xs ${
                period === value
                  ? 'border-[#cf454b] bg-[#cf454b] font-semibold text-white'
                  : 'border-[#e5e0e0] bg-white text-[#667085]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-[#f2d5d5] bg-[#fff7f7] px-3 py-2 text-xs text-[#b42318]">
          {error}
        </p>
      )}

      {isLoading ? (
        <div role="status" className="rounded-[18px] border border-[#e6e1e1] bg-white p-5 text-xs text-[#667085]">
          Loading reports…
        </div>
      ) : tab === 'revenue' && sales ? (
        <>
          <section aria-label="Revenue summary" className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
            <article className="min-h-[126px] rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-4">
              <p className="text-xs text-[#667085] md:text-sm">Fulfilled Revenue</p>
              <p className="mt-1 text-[28px] font-bold leading-9 md:mt-2 md:text-[34px] md:leading-10">
                {formatCurrency(sales.fulfilled_revenue)}
              </p>
              <span className="mt-1 inline-flex rounded-full bg-[#dcfce7] px-2 py-1 text-[9px] font-medium text-[#17392d] md:mt-2 md:text-[11px]">
                {sales.fulfilled_orders} Fulfilled
              </span>
            </article>
            <article className="min-h-[126px] rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-4">
              <p className="text-xs text-[#667085] md:text-sm">Avg. Order Value</p>
              <p className="mt-1 text-[28px] font-bold leading-9 md:mt-2 md:text-[34px] md:leading-10">
                {formatCurrency(sales.average_order_value)}
              </p>
              <span className="mt-1 inline-flex rounded-full bg-[#e5e7eb] px-2 py-1 text-[9px] font-medium text-[#667085] md:mt-2 md:text-[11px]">
                {sales.expired_orders} Expired (24h)
              </span>
            </article>
            <section
              aria-labelledby="revenue-after-waste-heading"
              className="col-span-2 flex flex-col justify-center rounded-[16px] border border-[#e6e1e1] bg-white px-3.5 py-3 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-4 lg:col-span-1 lg:rounded-[18px]"
            >
              <h2 id="revenue-after-waste-heading" className="mb-2 text-xs font-semibold text-[#17392d] md:text-sm">
                Revenue After Waste
              </h2>
              <div className="space-y-1.5 text-[11px] md:text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#667085]">Fulfilled Revenue</span>
                  <span className="font-medium">{formatCurrency(sales.fulfilled_revenue)}</span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[#667085]">Less: Waste Loss</span>
                  <span className="font-semibold text-[#cf454b]">
                    -{formatCurrency(sales.waste_deduction)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-[#e6e1e1] pt-1.5 text-xs font-bold md:text-sm">
                  <span>Net Revenue</span>
                  <span className={sales.net_revenue < 0 ? 'text-[#cf454b]' : 'text-[#17392d]'}>
                    {formatCurrency(sales.net_revenue)}
                  </span>
                </div>
              </div>
            </section>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)] lg:items-start">
            <RevenueChart chart={sales.chart} chartRange={sales.chart_range} />

            <div className="space-y-4">
              <section
                aria-labelledby="top-selling-heading"
                className="rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 pb-3 pt-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:p-5"
              >
                <div className="mb-3 flex items-center justify-between">
                  <h2 id="top-selling-heading" className="text-[15px] font-semibold md:text-base">
                    Top Selling Bouquets
                  </h2>
                  <span className="rounded-full bg-[#dcfce7] px-2 py-1 text-[9px] font-medium text-[#17392d] md:text-[11px]">
                    {periods.find((option) => option.value === period)?.label}
                  </span>
                </div>
                {sales.top_products.length ? (
                  <ol className="divide-y divide-[#e6e1e1]">
                    {sales.top_products.map((product, index) => (
                      <li
                        key={product.product_name}
                        className="flex min-h-[37px] items-center justify-between gap-3 py-2 text-[11px] md:text-xs"
                      >
                        <span className="min-w-0">
                          {index + 1}. {product.product_name} ({product.quantity_sold} sold)
                        </span>
                        <span className="shrink-0 font-semibold">
                          {formatCurrency(product.revenue)}
                        </span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="py-2 text-xs text-[#667085]">No fulfilled sales in this period.</p>
                )}
              </section>

              <section
                aria-labelledby="addons-breakdown-heading"
                className="rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 pb-3 pt-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:p-5"
              >
                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <h2 id="addons-breakdown-heading" className="text-[15px] font-semibold md:text-base">
                      Add-Ons Breakdown
                    </h2>
                    <p className="text-[10px] text-[#667085] md:text-xs">
                      Included in fulfilled revenue
                    </p>
                  </div>
                  <span className="shrink-0 rounded-full bg-[#dcfce7] px-2 py-1 text-[9px] font-medium text-[#17392d] md:text-[11px]">
                    {periods.find((option) => option.value === period)?.label}
                  </span>
                </div>
                {sales.add_ons.length ? (
                  <>
                    <ol className="divide-y divide-[#e6e1e1]">
                      {sales.add_ons.map((addOn, index) => (
                        <li
                          key={addOn.add_on_name}
                          className="flex min-h-[37px] items-center justify-between gap-3 py-2 text-[11px] md:text-xs"
                        >
                          <span className="min-w-0">
                            {index + 1}. {addOn.add_on_name} ({addOn.quantity_sold} sold)
                          </span>
                          <span className="shrink-0 font-semibold">
                            {formatCurrency(addOn.revenue)}
                          </span>
                        </li>
                      ))}
                    </ol>
                    <div className="mt-2 flex items-center justify-between gap-3 border-t border-[#e6e1e1] pt-2.5 text-xs font-semibold text-[#17392d] md:text-sm">
                      <span>
                        Total Add-Ons ({sales.add_ons.reduce((sum, item) => sum + item.quantity_sold, 0)} sold)
                      </span>
                      <span className="shrink-0">{formatCurrency(sales.add_on_revenue)}</span>
                    </div>
                  </>
                ) : (
                  <p className="py-2 text-xs text-[#667085]">No add-ons sold in this period.</p>
                )}
              </section>
            </div>
          </div>
        </>
      ) : waste ? (
        <>
          <section aria-label="Waste summary" className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4">
            <article className="min-h-[112px] rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-4">
              <p className="text-xs text-[#667085] md:text-sm">Waste Entries</p>
              <p className="mt-1 text-[30px] font-bold leading-9 md:mt-2 md:text-[34px] md:leading-10">{waste.entry_count}</p>
              <span className="mt-1 inline-flex rounded-full bg-[#dcfce7] px-2 py-1 text-[9px] font-medium text-[#17392d] md:mt-2 md:text-[11px]">
                {periods.find((option) => option.value === period)?.label}
              </span>
            </article>
            <article className="min-h-[112px] rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 py-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-4">
              <p className="text-xs text-[#667085] md:text-sm">Items Affected</p>
              <p className="mt-1 text-[30px] font-bold leading-9 md:mt-2 md:text-[34px] md:leading-10">{waste.affected_items}</p>
              <span className="mt-1 inline-flex rounded-full bg-[#e5e7eb] px-2 py-1 text-[9px] font-medium text-[#667085] md:mt-2 md:text-[11px]">
                {waste.items.length} unique materials
              </span>
            </article>
            <article className="col-span-2 flex items-center justify-between gap-3 rounded-[16px] border border-[#f2d5d8] bg-white px-3.5 py-3 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:col-span-1 md:flex-col md:items-start md:justify-between md:rounded-[18px] md:px-5 md:py-4">
              <div>
                <p className="text-xs text-[#667085] md:text-sm">Total Waste Cost</p>
                <p className="mt-1 text-[24px] font-bold leading-7 text-[#cf454b] md:mt-2 md:text-[34px] md:leading-10">
                  {formatCurrency(waste.total_waste_cost)}
                </p>
              </div>
              <span className="rounded-full bg-[#fff0f1] px-2.5 py-1 text-[9px] font-semibold text-[#cf454b] md:text-[11px]">
                Waste Loss
              </span>
            </article>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
            <section
              aria-labelledby="waste-breakdown-heading"
              className="rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 pb-3 pt-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:p-5"
            >
              <h2 id="waste-breakdown-heading" className="mb-3 text-[15px] font-semibold md:text-base">
                Waste Breakdown
              </h2>
              {waste.items.length ? (
                <ul className="divide-y divide-[#e6e1e1]">
                  {waste.items.map((item) => (
                    <li
                      key={item.item_name}
                      className="flex min-h-[43px] items-center justify-between gap-3 py-2 text-[11px] md:text-xs"
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">{item.item_name}</span>
                        <span className="text-[9px] text-[#667085] md:text-[11px]">
                          {item.entries} {item.entries === 1 ? 'entry' : 'entries'}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block font-semibold">
                          {formatWasteQuantity(item.quantity_wasted, item.unit)}
                        </span>
                        <span className="block text-[10px] font-semibold text-[#cf454b] md:text-xs">
                          -{formatCurrency(item.waste_cost)}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-xs text-[#667085]">No waste logged in this period.</p>
              )}
            </section>

            <section
              aria-labelledby="recent-waste-heading"
              className="rounded-[18px] border border-[#e6e1e1] bg-white px-3.5 pb-3 pt-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:p-5"
            >
              <h2 id="recent-waste-heading" className="mb-3 text-[15px] font-semibold md:text-base">
                Recent Waste
              </h2>
              {waste.entries.length ? (
                <ul className="space-y-3">
                  {waste.entries.map((entry) => (
                    <li key={entry.waste_log_item_id} className="flex justify-between gap-3 text-[11px] md:text-xs">
                      <span className="min-w-0">
                        <span className="block font-medium">{entry.item_name}</span>
                        <span className="text-[9px] text-[#667085] md:text-[11px]">{entry.waste_reason}</span>
                      </span>
                      <span className="shrink-0 text-right">
                        <span className="block text-[#667085]">
                          {formatWasteQuantity(entry.quantity_wasted, entry.unit)}
                        </span>
                        <span className="block text-[10px] font-semibold text-[#cf454b] md:text-xs">
                          -{formatCurrency(entry.waste_cost)}
                        </span>
                        <span className="mt-1 block text-[9px] text-[#667085] md:text-[11px]">
                          {new Intl.DateTimeFormat('en-US', {
                            month: 'short',
                            day: 'numeric',
                            timeZone: 'Asia/Manila',
                          }).format(parseSupabaseTimestampAsUtc(entry.log_date))}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-xs text-[#667085]">No waste logged in this period.</p>
              )}
            </section>
          </div>
        </>
      ) : (
        <p className="rounded-[18px] border border-[#e6e1e1] bg-white p-4 text-xs text-[#667085]">
          No report data is available for this period.
        </p>
      )}
    </div>
  )
}

export default ReportsPage