export const DEFAULT_DELIVERY_FEE = 75

export interface ShopSettings {
  shopName: string
  shopLocation: string
  gcashNumber: string
  gcashAccountName: string
  deliveryFee: number
  openHour: number
  closeHour: number
  minLeadTimeMinutes: number
}

const env =
  (import.meta as { env?: Record<string, string | undefined> }).env ?? {}

function parseDeliveryFee(raw: string | undefined): number {
  if (!raw?.trim()) return DEFAULT_DELIVERY_FEE
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_DELIVERY_FEE
  return Math.round(parsed * 100) / 100
}

export const SHOP_CONFIG: ShopSettings = {
  shopName: env.VITE_SHOP_NAME?.trim() || 'Bloomed',
  shopLocation: env.VITE_SHOP_LOCATION?.trim() || 'Iligan City',
  gcashNumber: env.VITE_SHOP_GCASH_NUMBER?.trim() || '0917 555 0143',
  gcashAccountName: env.VITE_SHOP_GCASH_NAME?.trim() || 'Bloomed Florals',
  deliveryFee: parseDeliveryFee(env.VITE_DELIVERY_FEE),
  openHour: 8,
  closeHour: 20,
  minLeadTimeMinutes: 120,
}
