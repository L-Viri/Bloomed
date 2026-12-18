export interface SalesProductBreakdownItem {
  product_name: string
  quantity_sold: number
  revenue: number
}

export interface SalesAddOnBreakdownItem {
  add_on_name: string
  quantity_sold: number
  revenue: number
}

export interface SalesBreakdownOrderLike {
  items: Array<{
    product_name: string
    quantity: number
    sub_total: number
  }>
  charges: Array<{
    label: string
    amount: number
  }>
}

export interface SalesBreakdownResult {
  top_products: SalesProductBreakdownItem[]
  add_ons: SalesAddOnBreakdownItem[]
  add_on_revenue: number
}

function roundCurrency(value: number): number {
  return Math.round(value * 100) / 100
}

function isDeliveryFeeCharge(label: string): boolean {
  return label.trim().toLowerCase() === 'delivery fee'
}

/**
 * Aggregates fulfilled order items and non-delivery add-on charges separately
 * so add-on revenue is never double-counted inside bouquet totals.
 */
export function aggregateSalesBreakdown(
  orders: SalesBreakdownOrderLike[],
  topProductLimit = 3,
): SalesBreakdownResult {
  const productTotals = new Map<string, SalesProductBreakdownItem>()
  const addOnTotals = new Map<string, SalesAddOnBreakdownItem>()

  for (const order of orders) {
    for (const item of order.items) {
      const current = productTotals.get(item.product_name) ?? {
        product_name: item.product_name,
        quantity_sold: 0,
        revenue: 0,
      }
      current.quantity_sold += item.quantity
      current.revenue = roundCurrency(current.revenue + item.sub_total)
      productTotals.set(item.product_name, current)
    }

    for (const charge of order.charges) {
      const cleanLabel = charge.label.trim()
      if (!cleanLabel || isDeliveryFeeCharge(cleanLabel)) continue

      const key = cleanLabel.toLowerCase()
      const current = addOnTotals.get(key) ?? {
        add_on_name: cleanLabel,
        quantity_sold: 0,
        revenue: 0,
      }
      current.quantity_sold += 1
      current.revenue = roundCurrency(current.revenue + Math.max(0, charge.amount))
      addOnTotals.set(key, current)
    }
  }

  const top_products = [...productTotals.values()]
    .sort(
      (first, second) =>
        second.revenue - first.revenue
        || second.quantity_sold - first.quantity_sold
        || first.product_name.localeCompare(second.product_name),
    )
    .slice(0, topProductLimit)

  const add_ons = [...addOnTotals.values()].sort(
    (first, second) =>
      second.revenue - first.revenue
      || second.quantity_sold - first.quantity_sold
      || first.add_on_name.localeCompare(second.add_on_name),
  )

  const add_on_revenue = roundCurrency(
    add_ons.reduce((sum, item) => sum + item.revenue, 0),
  )

  return {
    top_products,
    add_ons,
    add_on_revenue,
  }
}
