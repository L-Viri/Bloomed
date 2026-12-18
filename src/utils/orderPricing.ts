import { SHOP_CONFIG } from '../config/shopConfig.ts'

export type AddOnPricingInput = string | { label: string; amount: number }

export interface OrderPricingItem {
  product_id: number
  product_name: string
  selling_price: number
  quantity: number
}

export interface OrderPricingResult {
  items: Array<{
    product_id: number
    product_name: string
    quantity: number
    amount: number
  }>
  subtotal: number
  charges: Array<{ label: string; amount: number }>
  total: number
}

export function formatAddOnNoteLabel(label: string, amount: number): string {
  const cleanLabel = label.trim()
  const rounded = Math.max(0, Math.round(amount * 100) / 100)
  const formattedAmount = Number.isInteger(rounded)
    ? String(rounded)
    : String(Number(rounded.toFixed(2)))
  return `${cleanLabel} (+₱${formattedAmount})`
}

export function parseAddOnCharge(raw: AddOnPricingInput): { label: string; amount: number } {
  if (typeof raw !== 'string') {
    return {
      label: raw.label.trim(),
      amount: Math.max(0, Math.round(raw.amount * 100) / 100),
    }
  }

  const trimmed = raw.trim()
  const formattedMatch = trimmed.match(/^(.*?)\s*\(\+?₱\s*(\d+(?:\.\d{1,2})?)\)\s*$/)
  if (formattedMatch) {
    return {
      label: formattedMatch[1].trim(),
      amount: Math.max(0, Math.round(Number(formattedMatch[2]) * 100) / 100),
    }
  }

  const lower = trimmed.toLowerCase()
  if (lower === 'greeting card') return { label: 'Greeting Card', amount: 50 }
  if (lower === 'satin ribbon') return { label: 'Satin Ribbon', amount: 25 }
  if (/greeting card/i.test(trimmed)) return { label: trimmed, amount: 50 }
  if (/satin ribbon/i.test(trimmed)) return { label: trimmed, amount: 25 }
  return { label: trimmed, amount: 0 }
}

export function calculateOrderPricing(
  items: OrderPricingItem[],
  options: {
    addOns?: AddOnPricingInput[]
    fulfillmentType: 'Delivery' | 'Pick-up' | 'Store Pickup'
    deliveryFee?: number
  },
): OrderPricingResult {
  const pricedItems = items.map((item) => ({
    product_id: item.product_id,
    product_name: item.product_name,
    quantity: item.quantity,
    amount: Math.round(item.selling_price * 100) * item.quantity / 100,
  }))
  const subtotalInCents = pricedItems.reduce(
    (sum, item) => sum + Math.round(item.amount * 100),
    0,
  )
  const charges = (options.addOns ?? []).map((entry) => parseAddOnCharge(entry))
  const resolvedDeliveryFee =
    typeof options.deliveryFee === 'number' && Number.isFinite(options.deliveryFee) && options.deliveryFee >= 0
      ? Math.round(options.deliveryFee * 100) / 100
      : SHOP_CONFIG.deliveryFee
  if (options.fulfillmentType === 'Delivery') {
    charges.push({ label: 'Delivery Fee', amount: resolvedDeliveryFee })
  }
  const chargesInCents = charges.reduce(
    (sum, charge) => sum + Math.round(charge.amount * 100),
    0,
  )

  return {
    items: pricedItems,
    subtotal: subtotalInCents / 100,
    charges,
    total: (subtotalInCents + chargesInCents) / 100,
  }
}
