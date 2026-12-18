import type { SupabaseClient } from '@supabase/supabase-js'
import { SHOP_CONFIG, type ShopSettings } from '../config/shopConfig'
import type {
  Customer,
  CustomerOrder,
  Fulfillment,
  InventoryItem,
  InventoryTransaction,
  OrderItem,
  Payment,
  Product,
  ProductMaterial,
  WasteLog,
  WasteLogItem,
} from '../types/models'
import {
  calculateOrderPricing,
  formatAddOnNoteLabel,
  parseAddOnCharge,
  type AddOnPricingInput,
} from '../utils/orderPricing'
import {
  aggregateSalesBreakdown,
  type SalesAddOnBreakdownItem,
} from '../utils/salesReportBreakdown'
import {
  createSafeImageStoragePath,
  sanitizeCardMessage,
  sanitizeSingleLineInput,
  validateRecipeImageFile,
  validateShopSettingsInput,
} from '../utils/securityValidation'
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient'

const PAYMENT_WINDOW_MS = 24 * 60 * 60 * 1000
const MAX_INVENTORY_AMOUNT = 99_999_999.99
const MANILA_TIME_ZONE = 'Asia/Manila'
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000
const SUPABASE_PAGE_SIZE = 1000
const ADD_ON_PRODUCT_TYPE = 'Add-On'

export const CATALOG_UPDATED_EVENT = 'bloomed:catalog-updated'
export const DEMO_STATE_STORAGE_KEY = 'bloomed:demo-store-v1'

let lastSyncedDemoSnapshot: string | null = null
let lastAutoExpireCheckMs = 0
const mockShopSettings: ShopSettings = { ...SHOP_CONFIG }

function persistDemoState(): void {
  if (typeof window === 'undefined' || isSupabaseConfigured) return
  try {
    const serialized = JSON.stringify({
      addOns: mockAddOns,
      products: mockProducts,
      materialsByProduct: mockMaterialsByProduct,
      inventoryItems: mockInventoryItems,
      inventoryQuantities: [...mockInventoryQuantities.entries()],
      openingStockQuantities: [...mockOpeningStockQuantities.entries()],
      inventoryTransactions: mockInventoryTransactions,
      restockBatchRemaining: [...mockRestockBatchRemaining.entries()],
      wasteLogs: mockWasteLogs,
      orders: mockOrders,
      shopSettings: mockShopSettings,
    })
    lastSyncedDemoSnapshot = serialized
    window.localStorage.setItem(DEMO_STATE_STORAGE_KEY, serialized)
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

function hydrateDemoStateFromStorage(): void {
  if (typeof window === 'undefined' || isSupabaseConfigured) return
  try {
    const raw = window.localStorage.getItem(DEMO_STATE_STORAGE_KEY)
    if (!raw || raw === lastSyncedDemoSnapshot) return
    const parsed = JSON.parse(raw) as {
      addOns?: MockAddOnRecord[]
      products?: MockProduct[]
      materialsByProduct?: Record<number, MockMaterial[]>
      inventoryItems?: InventoryListItem[]
      inventoryQuantities?: Array<[number, number]>
      openingStockQuantities?: Array<[number, number]>
      inventoryTransactions?: InventoryTransaction[]
      restockBatchRemaining?: Array<[number, number]>
      wasteLogs?: WasteLogEntry[]
      orders?: OrderRecord[]
      shopSettings?: Partial<ShopSettings>
    }
    if (!parsed || typeof parsed !== 'object') return

    if (Array.isArray(parsed.addOns)) {
      mockAddOns.splice(0, mockAddOns.length, ...parsed.addOns)
    }
    if (Array.isArray(parsed.products)) {
      mockProducts.splice(0, mockProducts.length, ...parsed.products)
    }
    if (parsed.materialsByProduct && typeof parsed.materialsByProduct === 'object') {
      for (const key of Object.keys(mockMaterialsByProduct)) {
        delete mockMaterialsByProduct[Number(key)]
      }
      for (const [key, value] of Object.entries(parsed.materialsByProduct)) {
        if (Array.isArray(value)) {
          mockMaterialsByProduct[Number(key)] = value
        }
      }
    }
    if (Array.isArray(parsed.inventoryItems)) {
      mockInventoryItems.splice(0, mockInventoryItems.length, ...parsed.inventoryItems)
    }
    if (Array.isArray(parsed.inventoryQuantities)) {
      mockInventoryQuantities.clear()
      for (const [id, qty] of parsed.inventoryQuantities) {
        if (typeof id === 'number' && typeof qty === 'number') {
          mockInventoryQuantities.set(id, qty)
        }
      }
    }
    if (Array.isArray(parsed.openingStockQuantities)) {
      mockOpeningStockQuantities.clear()
      for (const [id, qty] of parsed.openingStockQuantities) {
        if (typeof id === 'number' && typeof qty === 'number') {
          mockOpeningStockQuantities.set(id, qty)
        }
      }
    }
    if (Array.isArray(parsed.inventoryTransactions)) {
      mockInventoryTransactions.splice(
        0,
        mockInventoryTransactions.length,
        ...parsed.inventoryTransactions,
      )
    }
    if (Array.isArray(parsed.restockBatchRemaining)) {
      mockRestockBatchRemaining.clear()
      for (const [id, qty] of parsed.restockBatchRemaining) {
        if (typeof id === 'number' && typeof qty === 'number') {
          mockRestockBatchRemaining.set(id, qty)
        }
      }
    }
    if (Array.isArray(parsed.wasteLogs)) {
      mockWasteLogs.splice(0, mockWasteLogs.length, ...parsed.wasteLogs)
    }
    if (Array.isArray(parsed.orders)) {
      mockOrders.splice(0, mockOrders.length, ...parsed.orders)
    }
    if (parsed.shopSettings && typeof parsed.shopSettings === 'object') {
      const s = parsed.shopSettings
      if (typeof s.shopName === 'string' && s.shopName.trim()) {
        mockShopSettings.shopName = s.shopName.trim()
      }
      if (typeof s.shopLocation === 'string' && s.shopLocation.trim()) {
        mockShopSettings.shopLocation = s.shopLocation.trim()
      }
      if (typeof s.gcashNumber === 'string' && s.gcashNumber.trim()) {
        mockShopSettings.gcashNumber = s.gcashNumber.trim()
      }
      if (typeof s.gcashAccountName === 'string' && s.gcashAccountName.trim()) {
        mockShopSettings.gcashAccountName = s.gcashAccountName.trim()
      }
      if (typeof s.deliveryFee === 'number' && Number.isFinite(s.deliveryFee) && s.deliveryFee >= 0) {
        mockShopSettings.deliveryFee = s.deliveryFee
      }
    }
    lastSyncedDemoSnapshot = raw
  } catch {
    // Ignore malformed storage snapshots.
  }
}

function notifyCatalogUpdated(): void {
  if (typeof window === 'undefined') return
  persistDemoState()
  window.dispatchEvent(new CustomEvent(CATALOG_UPDATED_EVENT))
  try {
    window.localStorage.setItem(CATALOG_UPDATED_EVENT, String(Date.now()))
  } catch {
    // Ignore storage errors in restricted browsing contexts.
  }
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

export type OrderWorkflowStatus =
  | 'Pending Payment'
  | 'Confirmed'
  | 'Ready'
  | 'Delivered'
  | 'Rejected'

export interface OrderItemInput {
  product_id: number
  quantity: number
  customization_notes?: string | null
}

export type NewOrderPaymentStatus = 'Pending Verification' | 'Paid'

export interface NewOrderInput {
  customer_name: string
  customer_phone: string
  messenger_account?: string | null
  recipient_name?: string | null
  recipient_phone?: string | null
  items: OrderItemInput[]
  add_ons?: AddOnPricingInput[]
  gift_message?: string | null
  fulfillment_type: 'Delivery' | 'Pick-up'
  fulfillment_date: string
  delivery_address?: string | null
  customization_notes?: string | null
  payment_status: NewOrderPaymentStatus
  payment_method?: string
}

export interface StockShortage {
  inventory_item_id: number
  item_name: string
  quantity_required: number
  quantity_available: number
  shortage: number
}

export interface StockAvailability {
  available: boolean
  shortages: StockShortage[]
}

export interface PendingOrderResult {
  order: CustomerOrder
  stock: StockAvailability
}

export interface OrderDisplayItem {
  order_item_id: number
  product_id: number
  product_name: string
  quantity: number
  unit_price: number
  sub_total: number
  details: string
}

export interface OrderCharge {
  label: string
  amount: number
}

export interface OrderRecord {
  order: CustomerOrder
  order_number: string
  customer_name: string
  customer_phone: string | null
  fulfillment: Fulfillment | null
  payment: Payment | null
  items: OrderDisplayItem[]
  charges: OrderCharge[]
  stock: StockAvailability
}

export interface InventoryListItem extends InventoryItem {
  expires_in_days: number | null
  opening_stock_remaining?: number
}

export interface InventoryRestockBatch {
  transaction_id: number
  inventory_item_id: number
  staff_id: number
  quantity_changed: number
  remaining_quantity: number
  transaction_date: string
  expires_at?: string | null
}

export interface InventoryBatchMutationResult {
  batch: InventoryRestockBatch
  item: InventoryListItem
}

export interface NewInventoryItemInput {
  item_name: string
  category: 'Fresh Stems' | 'Materials'
  unit: string
  starting_quantity: number
  reorder_level: number
  unit_cost: number
  received_date: string | null
  expiry_date: string | null
}

export interface InventoryItemCreationResult {
  item: InventoryListItem
  batch: InventoryRestockBatch | null
}

export interface RecipeMaterialInput {
  inventory_item_id: number
  quantity_required: number
}

export interface RecipeMaterialRecord extends RecipeMaterialInput {
  item_name: string
  unit: string
  quantity_available: number
}

export interface RecipeRecord {
  product: Product
  materials: RecipeMaterialRecord[]
  can_make: number
}

export interface RecipeInput {
  product_name: string
  product_type: string
  selling_price: number
  product_desc: string
  image_url?: string | null
  materials: RecipeMaterialInput[]
}

export interface WasteLogEntry {
  waste_log_id: number
  waste_log_item_id: number
  inventory_item_id: number
  staff_id: number
  item_name: string
  quantity_wasted: number
  unit: string
  unit_cost: number
  waste_cost: number
  waste_reason: string
  log_date: string
  log_notes: string | null
  source_transaction_id?: number | null
  source_opening_stock?: boolean
}

export interface DeletedWasteEntry {
  entry: WasteLogEntry
}

export interface RestockBatchInput {
  inventory_item_id: number
  quantity: number
  expires_in_days: number | null
  received_date?: string | null
  expiry_date?: string | null
  unit_cost?: number | null
}

export interface WasteBatchInput {
  inventory_item_id: number
  quantity: number
  reason: string
  source_transaction_id: number | null
  source_opening_stock: boolean
}

export interface WasteSubmission {
  waste_log_id: number
  entries: WasteLogEntry[]
}

export type ReportPeriod = 'today' | 'week' | 'month'

export interface ReportChartPoint {
  label: string
  value: number
}

export interface TopSellingProduct {
  product_name: string
  quantity_sold: number
  revenue: number
}

export type TopSellingAddOn = SalesAddOnBreakdownItem

export interface SalesReport {
  fulfilled_revenue: number
  waste_deduction: number
  net_revenue: number
  fulfilled_orders: number
  average_order_value: number
  expired_orders: number
  chart_range: string
  chart: ReportChartPoint[]
  top_products: TopSellingProduct[]
  add_ons: TopSellingAddOn[]
  add_on_revenue: number
}

export interface WasteReportItem {
  item_name: string
  quantity_wasted: number
  waste_cost: number
  unit: string
  entries: number
}

export interface WasteReport {
  entry_count: number
  affected_items: number
  total_waste_cost: number
  items: WasteReportItem[]
  entries: WasteLogEntry[]
}

export interface ReportsData {
  sales: SalesReport
  waste: WasteReport
}

export interface AddOnItem {
  add_on_id: number
  name: string
  price: number
  description: string
}

export interface NewAddOnInput {
  name: string
  price: number
  description?: string | null
}

type MockProduct = Product

interface MockAddOnRecord extends AddOnItem {
  active: boolean
}

const mockAddOns: MockAddOnRecord[] = [
  {
    add_on_id: 1001,
    name: 'Greeting Card',
    price: 50,
    description: 'Personalized message card',
    active: true,
  },
  {
    add_on_id: 1002,
    name: 'Satin Ribbon',
    price: 25,
    description: 'Premium satin wrap ribbon',
    active: true,
  },
]

interface MockMaterial {
  inventory_item_id: number
  item_name: string
  quantity_required: number
  quantity_available: number
}

const mockProducts: MockProduct[] = [
  {
    product_id: 1,
    product_name: 'Pink Tulip Wrap',
    product_type: 'Wrap',
    selling_price: 1200,
    product_desc: 'A pink tulip hand-tied wrap.',
    active: true,
  },
  {
    product_id: 2,
    product_name: 'Classic Red Roses',
    product_type: 'Bouquet',
    selling_price: 1100,
    product_desc: 'Classic red roses with eucalyptus.',
    active: false,
  },
  {
    product_id: 3,
    product_name: 'Sunflower Bouquet',
    product_type: 'Bouquet',
    selling_price: 950,
    product_desc: 'Sunflowers with baby’s breath.',
    active: true,
  },
  {
    product_id: 4,
    product_name: 'Tangled-Inspired Bouquet',
    product_type: 'Bouquet',
    selling_price: 1850,
    product_desc: 'Lavender roses with soft seasonal stems.',
    active: true,
  },
  {
    product_id: 5,
    product_name: 'Forget-Me-Not',
    product_type: 'Bouquet',
    selling_price: 500,
    product_desc: 'A delicate forget-me-not bunch.',
    active: false,
  },
  {
    product_id: 6,
    product_name: 'Moondrop Flower',
    product_type: 'Bouquet',
    selling_price: 400,
    product_desc: 'A moondrop flower bunch.',
    active: false,
  },
]

const mockMaterialsByProduct: Record<number, MockMaterial[]> = {
  1: [
    { inventory_item_id: 1, item_name: 'Pink Tulips', quantity_required: 8, quantity_available: 22 },
    { inventory_item_id: 2, item_name: 'Eucalyptus', quantity_required: 2, quantity_available: 25 },
    { inventory_item_id: 11, item_name: 'Kraft Wrap', quantity_required: 1, quantity_available: 5 },
  ],
  2: [
    { inventory_item_id: 3, item_name: 'Classic Red Roses', quantity_required: 12, quantity_available: 48 },
    { inventory_item_id: 2, item_name: 'Eucalyptus', quantity_required: 3, quantity_available: 25 },
    { inventory_item_id: 9, item_name: 'Satin Ribbon', quantity_required: 1, quantity_available: 30 },
  ],
  3: [
    { inventory_item_id: 4, item_name: 'Sunflowers', quantity_required: 5, quantity_available: 30 },
    { inventory_item_id: 10, item_name: 'Baby’s Breath', quantity_required: 3, quantity_available: 30 },
    { inventory_item_id: 11, item_name: 'Kraft Wrap', quantity_required: 1, quantity_available: 5 },
  ],
  4: [
    { inventory_item_id: 6, item_name: 'Lavender Roses', quantity_required: 6, quantity_available: 0 },
    { inventory_item_id: 7, item_name: 'Forget-Me-Not', quantity_required: 3, quantity_available: 4 },
    { inventory_item_id: 8, item_name: 'Moondrop Flower', quantity_required: 2, quantity_available: 22 },
    { inventory_item_id: 9, item_name: 'Satin Ribbon', quantity_required: 1, quantity_available: 30 },
  ],
  5: [
    { inventory_item_id: 7, item_name: 'Forget-Me-Not stems', quantity_required: 6, quantity_available: 4 },
  ],
  6: [
    { inventory_item_id: 8, item_name: 'Moondrop stems', quantity_required: 5, quantity_available: 22 },
  ],
}

const mockInventoryItems: InventoryListItem[] = [
  {
    inventory_item_id: 3,
    item_name: 'Classic Red Roses',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 48,
    reorder_level: 12,
    unit_cost: 18,
    expires_in_days: 14,
  },
  {
    inventory_item_id: 1,
    item_name: 'Pink Tulips',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 22,
    reorder_level: 8,
    unit_cost: 15,
    expires_in_days: 8,
  },
  {
    inventory_item_id: 7,
    item_name: 'Forget-Me-Not',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 4,
    reorder_level: 8,
    unit_cost: 8,
    expires_in_days: 2,
  },
  {
    inventory_item_id: 5,
    item_name: 'Kraft Wrapping Paper',
    category: 'Materials',
    unit: 'sheets',
    quantity_available: 0,
    reorder_level: 10,
    unit_cost: 4,
    expires_in_days: null,
  },
  {
    inventory_item_id: 2,
    item_name: 'Eucalyptus',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 25,
    reorder_level: 6,
    unit_cost: 10,
    expires_in_days: 9,
  },
  {
    inventory_item_id: 4,
    item_name: 'Sunflowers',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 30,
    reorder_level: 10,
    unit_cost: 20,
    expires_in_days: 12,
  },
  {
    inventory_item_id: 6,
    item_name: 'Lavender Roses',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 0,
    reorder_level: 6,
    unit_cost: 18,
    expires_in_days: 4,
  },
  {
    inventory_item_id: 8,
    item_name: 'Moondrop Flower',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 22,
    reorder_level: 5,
    unit_cost: 12,
    expires_in_days: 7,
  },
  {
    inventory_item_id: 9,
    item_name: 'Satin Ribbon',
    category: 'Materials',
    unit: 'rolls',
    quantity_available: 30,
    reorder_level: 5,
    unit_cost: 15,
    expires_in_days: null,
  },
  {
    inventory_item_id: 10,
    item_name: 'Baby’s Breath',
    category: 'Fresh Stems',
    unit: 'stems',
    quantity_available: 30,
    reorder_level: 10,
    unit_cost: 10,
    expires_in_days: 10,
  },
  {
    inventory_item_id: 11,
    item_name: 'Kraft Wrap',
    category: 'Materials',
    unit: 'sheets',
    quantity_available: 5,
    reorder_level: 2,
    unit_cost: 4,
    expires_in_days: null,
  },
]

const mockInventoryQuantities = new Map(
  mockInventoryItems.map((item) => [item.inventory_item_id, item.quantity_available]),
)
const mockOpeningStockQuantities = new Map(mockInventoryQuantities)

const mockInventoryTransactions: InventoryTransaction[] = []
const mockRestockBatchRemaining = new Map<number, number>()
const mockWasteLogs: WasteLogEntry[] = [
  {
    waste_log_id: 1,
    waste_log_item_id: 1,
    inventory_item_id: 3,
    staff_id: 1,
    item_name: 'Classic Red Roses',
    quantity_wasted: 2,
    unit: 'stems',
    unit_cost: 18,
    waste_cost: 36,
    waste_reason: 'Wilted stems',
    log_date: mockDateAt(0, 9),
    log_notes: null,
  },
  {
    waste_log_id: 2,
    waste_log_item_id: 2,
    inventory_item_id: 5,
    staff_id: 1,
    item_name: 'Kraft Wrapping Paper',
    quantity_wasted: 1,
    unit: 'sheets',
    unit_cost: 4,
    waste_cost: 4,
    waste_reason: 'Damaged packaging',
    log_date: mockDateAt(0, 9, 30),
    log_notes: null,
  },
]

function parseSupabaseTimestampAsUtc(timestamp: string): Date {
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
  const isoTimestamp = timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T')
  return new Date(hasTimezone ? isoTimestamp : `${isoTimestamp}Z`)
}

function getManilaShiftedDate(date: Date): Date {
  return new Date(date.getTime() + MANILA_OFFSET_MS)
}

function mockDateAt(dayOffset: number, hour: number, minute = 0): string {
  const date = new Date()
  date.setDate(date.getDate() + dayOffset)
  date.setHours(hour, minute, 0, 0)
  return date.toISOString()
}

function makeMockOrder(
  orderId: number,
  customerId: number,
  customerName: string,
  phone: string,
  status: OrderWorkflowStatus,
  items: OrderDisplayItem[],
  fulfillmentType: string,
  hour: number,
  options: {
    dayOffset?: number
    minute?: number
    address?: string
    charges?: OrderCharge[]
    stockAvailable?: boolean
    paymentStatus?: string | null
    paymentMethod?: string | null
  } = {},
): OrderRecord {
  const dayOffset = options.dayOffset ?? 0
  const scheduledAt = mockDateAt(dayOffset, hour, options.minute ?? 0)
  const orderDate = mockDateAt(dayOffset, 10)
  const total = items.reduce((sum, item) => sum + item.sub_total, 0)
    + (options.charges ?? []).reduce((sum, charge) => sum + charge.amount, 0)
  const paymentStatus = options.paymentStatus ?? null
  const stock = checkMockStock(items.map((item) => ({
    product_id: item.product_id,
    quantity: item.quantity,
  })))

  return {
    order: {
      order_id: orderId,
      customer_id: customerId,
      order_date: orderDate,
      order_status: status,
      total_amount: total,
      payment_deadline: mockDateAt(dayOffset + 1, 10),
      delivered_at: null,
    },
    order_number: `#${String(orderId).padStart(4, '0')}`,
    customer_name: customerName,
    customer_phone: phone,
    fulfillment: {
      fulfillment_id: orderId,
      order_id: orderId,
      handled_by_staff_id: 1,
      fulfillment_type: fulfillmentType,
      fulfillment_status: status === 'Confirmed' ? 'Confirmed' : 'Pending',
      delivery_address: options.address ?? null,
      fulfillment_date: scheduledAt,
    },
    payment: paymentStatus
      ? {
          payment_id: 100 + orderId,
          order_id: orderId,
          verified_by_staff_id: paymentStatus === 'Verified' ? 1 : null,
          amount: total,
          payment_method: options.paymentMethod ?? 'GCash',
          payment_status: paymentStatus,
          paid_at: mockDateAt(dayOffset, 11),
        }
      : null,
    items,
    charges: options.charges ?? [],
    stock: options.stockAvailable === false
      ? { available: false, shortages: stock.shortages }
      : stock,
  }
}

function displayItem(
  id: number,
  productId: number,
  productName: string,
  quantity: number,
  unitPrice: number,
  details: string,
): OrderDisplayItem {
  return {
    order_item_id: id,
    product_id: productId,
    product_name: productName,
    quantity,
    unit_price: unitPrice,
    sub_total: quantity * unitPrice,
    details,
  }
}

function checkMockStock(items: OrderItemInput[]): StockAvailability {
  const requiredByInventory = new Map<number, {
    item_name: string
    required: number
    available: number
  }>()

  for (const item of items) {
    const materials = mockMaterialsByProduct[item.product_id]
    if (!materials) {
      throw new Error(`No material recipe exists for product ${item.product_id}.`)
    }

    for (const material of materials) {
      const current = requiredByInventory.get(material.inventory_item_id)
      requiredByInventory.set(material.inventory_item_id, {
        item_name: material.item_name,
        required: (current?.required ?? 0) + material.quantity_required * item.quantity,
        available: mockInventoryQuantities.get(material.inventory_item_id)
          ?? material.quantity_available,
      })
    }
  }

  const shortages: StockShortage[] = []
  for (const [inventoryItemId, requirement] of requiredByInventory) {
    if (requirement.required > requirement.available) {
      shortages.push({
        inventory_item_id: inventoryItemId,
        item_name: requirement.item_name,
        quantity_required: requirement.required,
        quantity_available: requirement.available,
        shortage: requirement.required - requirement.available,
      })
    }
  }

  return { available: shortages.length === 0, shortages }
}

function deductMockStock(items: OrderItemInput[]): void {
  for (const item of items) {
    for (const material of mockMaterialsByProduct[item.product_id] ?? []) {
      const available = mockInventoryQuantities.get(material.inventory_item_id)
        ?? material.quantity_available
      let deductionRemaining = material.quantity_required * item.quantity
      const openingAvailable = mockOpeningStockQuantities.get(material.inventory_item_id) ?? 0
      const openingDeduction = Math.min(openingAvailable, deductionRemaining)
      mockOpeningStockQuantities.set(material.inventory_item_id, openingAvailable - openingDeduction)
      deductionRemaining -= openingDeduction

      const batches = mockInventoryTransactions
        .filter((transaction) => transaction.inventory_item_id === material.inventory_item_id
          && transaction.transaction_type === 'Restock')
        .sort((first, second) => first.transaction_date.localeCompare(second.transaction_date)
          || first.transaction_id - second.transaction_id)
      for (const batch of batches) {
        const remaining = mockRestockBatchRemaining.get(batch.transaction_id) ?? batch.quantity_changed
        const batchDeduction = Math.min(remaining, deductionRemaining)
        mockRestockBatchRemaining.set(batch.transaction_id, remaining - batchDeduction)
        deductionRemaining -= batchDeduction
        if (deductionRemaining <= 0) break
      }

      if (deductionRemaining > 0) {
        throw new Error(`Demo FIFO batches do not cover inventory item ${material.inventory_item_id}.`)
      }
      mockInventoryQuantities.set(
        material.inventory_item_id,
        available - material.quantity_required * item.quantity,
      )
    }
  }
}

function cloneOrderRecord(record: OrderRecord): OrderRecord {
  return {
    ...record,
    order: { ...record.order },
    fulfillment: record.fulfillment ? { ...record.fulfillment } : null,
    payment: record.payment ? { ...record.payment } : null,
    items: record.items.map((item) => ({ ...item })),
    charges: record.charges.map((charge) => ({ ...charge })),
    stock: {
      available: record.stock.available,
      shortages: record.stock.shortages.map((shortage) => ({ ...shortage })),
    },
  }
}

const mockOrders: OrderRecord[] = [
  makeMockOrder(
    1,
    1,
    'Luigi Benedict Verador',
    '0917 555 0143',
    'Pending Payment',
    [
      displayItem(1, 1, 'Pink tulip wrap', 1, 1200, '8 pink tulips · 2 eucalyptus · kraft wrap'),
      displayItem(2, 2, 'Classic red roses', 1, 1100, '12 red roses · 3 eucalyptus · satin ribbon'),
    ],
    'Delivery',
    15,
    {
      address: 'Pala-o, Iligan City',
      charges: [
        { label: 'Greeting Card', amount: 50 },
        { label: 'Satin Ribbon', amount: 25 },
        { label: 'Delivery Fee', amount: 75 },
      ],
      paymentStatus: 'Pending Verification',
    },
  ),
  makeMockOrder(
    2,
    2,
    'Neo Eric Juarez',
    '0920 143 5566',
    'Confirmed',
    [displayItem(3, 3, 'Sunflower Bouquet', 1, 850, '8 sunflowers · kraft wrap')],
    'Pick-up',
    19,
    { paymentStatus: 'Verified' },
  ),
  makeMockOrder(
    3,
    3,
    'Leo Francis Jumawan',
    '0918 442 3810',
    'Pending Payment',
    [
      displayItem(4, 4, 'Tangled-Inspired Bouquet', 1, 900, 'Mixed stems · eucalyptus'),
      displayItem(5, 2, 'Classic red roses', 1, 1100, '12 red roses · 3 eucalyptus'),
      displayItem(6, 5, 'Forget-Me-Not', 3, 500, '6 stems per bouquet'),
      displayItem(7, 6, 'Moondrop Flower', 2, 400, '5 stems per bouquet'),
    ],
    'Delivery',
    21,
    {
      address: 'Pala-o, Iligan City',
      charges: [{ label: 'Delivery Fee', amount: 75 }],
      stockAvailable: false,
      paymentStatus: 'Pending Verification',
    },
  ),
  makeMockOrder(
    4,
    4,
    'Lee Angelo Amatiaga',
    '0995 764 9921',
    'Pending Payment',
    [displayItem(8, 1, 'Pink tulip wrap', 1, 1200, '8 pink tulips · kraft wrap')],
    'Delivery',
    21,
    {
      minute: 30,
      address: 'Tibanga, Iligan City',
      charges: [{ label: 'Delivery Fee', amount: 75 }],
      paymentStatus: 'Pending Verification',
    },
  ),
  makeMockOrder(
    5,
    5,
    'Mikaela Santos',
    '0916 701 4432',
    'Pending Payment',
    [displayItem(9, 3, 'Sunflower Bouquet', 1, 850, '8 sunflowers · kraft wrap')],
    'Pick-up',
    11,
    { dayOffset: 1 },
  ),
]

function assertOrderItems(items: OrderItemInput[]): void {
  if (items.length === 0) {
    throw new Error('An order must contain at least one item.')
  }

  for (const item of items) {
    if (!Number.isInteger(item.product_id) || item.product_id <= 0) {
      throw new Error('Each order item must have a valid product_id.')
    }

    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Each order item quantity must be a positive integer.')
    }
  }
}

export async function checkStockAvailability(
  items: OrderItemInput[],
): Promise<StockAvailability> {
  assertOrderItems(items)

  if (!isSupabaseConfigured) {
    return checkMockStock(items)
  }

  const supabase = getSupabaseClient()
  const productIds = [...new Set(items.map((item) => item.product_id))]
  const { data: materials, error: materialsError } = await supabase
    .from('product_material')
    .select('product_id, inventory_item_id, quantity_required')
    .in('product_id', productIds)

  if (materialsError) {
    throw new Error(`Could not load product recipes: ${materialsError.message}`)
  }

  const materialRows = (materials ?? []) as ProductMaterial[]
  const productIdsWithRecipes = new Set(materialRows.map((row) => row.product_id))
  const missingRecipes = productIds.filter((productId) => !productIdsWithRecipes.has(productId))

  if (missingRecipes.length > 0) {
    throw new Error(`No material recipe exists for product(s): ${missingRecipes.join(', ')}.`)
  }

  const orderedQuantityByProduct = new Map<number, number>()
  for (const item of items) {
    orderedQuantityByProduct.set(
      item.product_id,
      (orderedQuantityByProduct.get(item.product_id) ?? 0) + item.quantity,
    )
  }

  const requiredByInventoryItem = new Map<number, number>()
  for (const material of materialRows) {
    const orderedQuantity = orderedQuantityByProduct.get(material.product_id) ?? 0
    requiredByInventoryItem.set(
      material.inventory_item_id,
      (requiredByInventoryItem.get(material.inventory_item_id) ?? 0)
        + material.quantity_required * orderedQuantity,
    )
  }

  const inventoryItemIds = [...requiredByInventoryItem.keys()]
  const { data: inventoryItems, error: inventoryError } = await supabase
    .from('inventory_item')
    .select('inventory_item_id, item_name, quantity_available')
    .in('inventory_item_id', inventoryItemIds)

  if (inventoryError) {
    throw new Error(`Could not load inventory levels: ${inventoryError.message}`)
  }

  const inventoryById = new Map(
    ((inventoryItems ?? []) as Pick<
      InventoryItem,
      'inventory_item_id' | 'item_name' | 'quantity_available'
    >[]).map((item) => [item.inventory_item_id, item]),
  )

  const shortages: StockShortage[] = []
  for (const [inventoryItemId, quantityRequired] of requiredByInventoryItem) {
    const inventoryItem = inventoryById.get(inventoryItemId)
    if (!inventoryItem) {
      throw new Error(`Inventory item ${inventoryItemId} referenced by a recipe was not found.`)
    }

    if (inventoryItem.quantity_available < quantityRequired) {
      shortages.push({
        inventory_item_id: inventoryItemId,
        item_name: inventoryItem.item_name,
        quantity_required: quantityRequired,
        quantity_available: inventoryItem.quantity_available,
        shortage: quantityRequired - inventoryItem.quantity_available,
      })
    }
  }

  return { available: shortages.length === 0, shortages }
}

function computeStockAvailabilityFromData(
  items: OrderItemInput[],
  materialsByProductId: Map<number, ProductMaterial[]>,
  inventoryById: Map<number, Pick<InventoryItem, 'inventory_item_id' | 'item_name' | 'quantity_available'>>,
): StockAvailability {
  if (!items.length) {
    return { available: false, shortages: [] }
  }

  const orderedQuantityByProduct = new Map<number, number>()
  for (const item of items) {
    orderedQuantityByProduct.set(
      item.product_id,
      (orderedQuantityByProduct.get(item.product_id) ?? 0) + item.quantity,
    )
  }

  const requiredByInventoryItem = new Map<number, number>()
  for (const [productId, orderedQuantity] of orderedQuantityByProduct) {
    const productMaterials = materialsByProductId.get(productId) ?? []
    if (!productMaterials.length) {
      return { available: false, shortages: [] }
    }
    for (const material of productMaterials) {
      requiredByInventoryItem.set(
        material.inventory_item_id,
        (requiredByInventoryItem.get(material.inventory_item_id) ?? 0)
          + material.quantity_required * orderedQuantity,
      )
    }
  }

  const shortages: StockShortage[] = []
  for (const [inventoryItemId, quantityRequired] of requiredByInventoryItem) {
    const inventoryItem = inventoryById.get(inventoryItemId)
    const availableQty = inventoryItem?.quantity_available ?? 0
    if (availableQty < quantityRequired) {
      shortages.push({
        inventory_item_id: inventoryItemId,
        item_name: inventoryItem?.item_name ?? `Inventory Item #${inventoryItemId}`,
        quantity_required: quantityRequired,
        quantity_available: availableQty,
        shortage: quantityRequired - availableQty,
      })
    }
  }

  return { available: shortages.length === 0, shortages }
}

async function hydrateSupabaseOrders(
  supabase: SupabaseClient,
  orderRows: CustomerOrder[],
): Promise<OrderRecord[]> {
  if (!orderRows.length) {
    return []
  }

  const customerIds = [...new Set(orderRows.map((order) => order.customer_id))]
  const orderIds = orderRows.map((order) => order.order_id)

  const [
    { data: customers, error: customersError },
    { data: orderItems, error: orderItemsError },
    { data: payments, error: paymentsError },
    { data: fulfillments, error: fulfillmentsError },
  ] = await Promise.all([
    supabase.from('customer').select('*').in('customer_id', customerIds),
    supabase.from('order_item').select('*').in('order_id', orderIds),
    supabase.from('payment').select('*').in('order_id', orderIds).order('paid_at', { ascending: false }),
    supabase.from('fulfillment').select('*').in('order_id', orderIds),
  ])

  if (customersError) {
    throw new Error(`Could not load order customers: ${customersError.message}`)
  }
  if (orderItemsError) {
    throw new Error(`Could not load order items: ${orderItemsError.message}`)
  }
  if (paymentsError) {
    throw new Error(`Could not load order payments: ${paymentsError.message}`)
  }
  if (fulfillmentsError) {
    throw new Error(`Could not load order fulfillment: ${fulfillmentsError.message}`)
  }

  const customerById = new Map(
    ((customers ?? []) as Customer[]).map((customer) => [customer.customer_id, customer]),
  )
  const itemsByOrderId = new Map<number, OrderItem[]>()
  for (const item of (orderItems ?? []) as OrderItem[]) {
    const existing = itemsByOrderId.get(item.order_id) ?? []
    existing.push(item)
    itemsByOrderId.set(item.order_id, existing)
  }
  const productIds = [...new Set(((orderItems ?? []) as OrderItem[]).map((item) => item.product_id))]
  const { data: products, error: productsError } = productIds.length
    ? await supabase.from('product').select('product_id, product_name').in('product_id', productIds)
    : { data: [], error: null }

  if (productsError) {
    throw new Error(`Could not load order product names: ${productsError.message}`)
  }

  const productById = new Map(
    ((products ?? []) as Pick<Product, 'product_id' | 'product_name'>[])
      .map((product) => [product.product_id, product.product_name]),
  )
  const paymentByOrderId = new Map<number, Payment>()
  for (const payment of (payments ?? []) as Payment[]) {
    const current = paymentByOrderId.get(payment.order_id)
    if (
      !current
      || (payment.payment_status.trim().toLowerCase() === 'pending verification'
        && current.payment_status.trim().toLowerCase() !== 'pending verification')
    ) {
      paymentByOrderId.set(payment.order_id, payment)
    }
  }
  const fulfillmentByOrderId = new Map(
    ((fulfillments ?? []) as Fulfillment[]).map((fulfillment) => [
      fulfillment.order_id,
      fulfillment,
    ]),
  )

  const pendingProductIds = [...new Set(
    orderRows
      .filter((order) => !['Confirmed', 'Ready', 'Delivered'].includes(order.order_status))
      .flatMap((order) => (itemsByOrderId.get(order.order_id) ?? []).map((item) => item.product_id)),
  )]

  const materialsByProductId = new Map<number, ProductMaterial[]>()
  const inventoryById = new Map<
    number,
    Pick<InventoryItem, 'inventory_item_id' | 'item_name' | 'quantity_available'>
  >()

  if (pendingProductIds.length > 0) {
    const allMaterials: ProductMaterial[] = []
    for (const productIdChunk of chunkArray(pendingProductIds, 200)) {
      const { data: chunkMaterials, error: chunkMaterialsError } = await supabase
        .from('product_material')
        .select('product_id, inventory_item_id, quantity_required')
        .in('product_id', productIdChunk)

      if (chunkMaterialsError) {
        throw new Error(`Could not load product recipes: ${chunkMaterialsError.message}`)
      }
      allMaterials.push(...((chunkMaterials ?? []) as ProductMaterial[]))
    }

    for (const material of allMaterials) {
      const list = materialsByProductId.get(material.product_id) ?? []
      list.push(material)
      materialsByProductId.set(material.product_id, list)
    }

    const neededInventoryIds = [...new Set(allMaterials.map((row) => row.inventory_item_id))]
    for (const inventoryIdChunk of chunkArray(neededInventoryIds, 200)) {
      const { data: chunkInventory, error: chunkInventoryError } = await supabase
        .from('inventory_item')
        .select('inventory_item_id, item_name, quantity_available')
        .in('inventory_item_id', inventoryIdChunk)

      if (chunkInventoryError) {
        throw new Error(`Could not load inventory levels: ${chunkInventoryError.message}`)
      }
      for (const item of (chunkInventory ?? []) as Pick<
        InventoryItem,
        'inventory_item_id' | 'item_name' | 'quantity_available'
      >[]) {
        inventoryById.set(item.inventory_item_id, item)
      }
    }
  }

  return orderRows.map((order) => {
    const customer = customerById.get(order.customer_id)
    const sourceItems = itemsByOrderId.get(order.order_id) ?? []
    const displayItems = sourceItems.map((item) => ({
      order_item_id: item.order_item_id,
      product_id: item.product_id,
      product_name: productById.get(item.product_id) ?? `Product ${item.product_id}`,
      quantity: item.quantity,
      unit_price: item.unit_price,
      sub_total: item.sub_total,
      details: item.customization_notes ?? '',
    }))

    const noteLines = sourceItems.flatMap((item) =>
      (item.customization_notes ?? '')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
    )

    const seenAddOnLabels = new Set<string>()
    const parsedAddOns: { label: string; amount: number }[] = []
    for (const item of sourceItems) {
      for (const rawLine of (item.customization_notes ?? '').split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line) continue
        if (/^card message:/i.test(line)) break
        if (!line.toLowerCase().startsWith('add-on:')) continue
        const rawAddOn = line.slice('add-on:'.length).trim()
        if (!rawAddOn) continue
        const parsed = parseAddOnCharge(rawAddOn)
        const dedupeKey = parsed.label.toLowerCase()
        if (!dedupeKey || seenAddOnLabels.has(dedupeKey)) continue
        seenAddOnLabels.add(dedupeKey)
        parsedAddOns.push(parsed)
      }
    }

    const fulfillment = fulfillmentByOrderId.get(order.order_id) ?? null
    const isDelivery = fulfillment
      ? fulfillment.fulfillment_type === 'Delivery'
      : noteLines.some((line) => line.toLowerCase() === 'fulfillment: delivery')

    const pricing = sourceItems.length
      ? calculateOrderPricing(
          sourceItems.map((item) => ({
            product_id: item.product_id,
            product_name: productById.get(item.product_id) ?? `Product ${item.product_id}`,
            selling_price: item.unit_price,
            quantity: item.quantity,
          })),
          {
            addOns: parsedAddOns,
            fulfillmentType: isDelivery ? 'Delivery' : 'Pick-up',
          },
        )
      : null

    const itemsSubtotal = displayItems.reduce((sum, item) => sum + item.sub_total, 0)
    const reconstructedCharges = pricing
      ? pricing.charges.filter((charge) => (
          charge.label !== 'Delivery Fee'
          || (isDelivery && order.total_amount > itemsSubtotal)
        ))
      : []
    const chargesTotal = reconstructedCharges.reduce((sum, charge) => sum + charge.amount, 0)
    const effectiveTotalAmount = Math.max(order.total_amount, itemsSubtotal + chargesTotal)
    const stock = ['Confirmed', 'Ready', 'Delivered'].includes(order.order_status)
      ? { available: true, shortages: [] }
      : computeStockAvailabilityFromData(
          sourceItems.map((item) => ({ product_id: item.product_id, quantity: item.quantity })),
          materialsByProductId,
          inventoryById,
        )

    return {
      order: {
        ...order,
        total_amount: effectiveTotalAmount,
      },
      order_number: order.public_reference?.trim() || `#${String(order.order_id).padStart(4, '0')}`,
      customer_name: customer
        ? `${customer.first_name} ${customer.last_name}`
        : 'Unknown customer',
      customer_phone: customer?.contact_number ?? null,
      fulfillment,
      payment: paymentByOrderId.get(order.order_id) ?? null,
      items: displayItems,
      charges: reconstructedCharges,
      stock,
    }
  })
}

export async function getDemoPendingReservedInventory(): Promise<Map<number, number>> {
  const reserved = new Map<number, number>()
  if (isSupabaseConfigured) return reserved
  hydrateDemoStateFromStorage()
  const nowMs = Date.now()
  for (const record of mockOrders) {
    if (record.order.order_status !== 'Pending Payment') continue
    const deadlineMs = parseSupabaseTimestampAsUtc(record.order.payment_deadline).getTime()
    if (Number.isFinite(deadlineMs) && deadlineMs <= nowMs) continue
    for (const item of record.items) {
      for (const material of mockMaterialsByProduct[item.product_id] ?? []) {
        reserved.set(
          material.inventory_item_id,
          (reserved.get(material.inventory_item_id) ?? 0)
            + material.quantity_required * item.quantity,
        )
      }
    }
  }
  return reserved
}

export async function getOrders(options: { limit?: number } = {}): Promise<OrderRecord[]> {
  const limit = Number.isInteger(options.limit) && (options.limit ?? 0) > 0
    ? options.limit!
    : 500

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const nowMs = Date.now()
    let expiredAny = false
    for (const record of mockOrders) {
      if (record.order.order_status !== 'Pending Payment') continue
      const deadlineMs = parseSupabaseTimestampAsUtc(record.order.payment_deadline).getTime()
      if (Number.isFinite(deadlineMs) && deadlineMs <= nowMs) {
        record.order.order_status = 'Expired'
        expiredAny = true
      }
    }
    if (expiredAny) {
      persistDemoState()
    }
    return mockOrders.slice(0, limit).map(cloneOrderRecord)
  }

  const supabase = getSupabaseClient()
  if (Date.now() - lastAutoExpireCheckMs > 5 * 60 * 1000) {
    lastAutoExpireCheckMs = Date.now()
    await supabase.rpc('expire_overdue_orders').then(
      () => undefined,
      () => undefined,
    )
  }

  const { data: orders, error: ordersError } = await supabase
    .from('customer_order')
    .select('*')
    .order('order_date', { ascending: false })
    .limit(limit)

  if (ordersError) {
    throw new Error(`Could not load orders: ${ordersError.message}`)
  }
  if (!orders?.length) {
    return []
  }

  return hydrateSupabaseOrders(supabase, orders as CustomerOrder[])
}

export async function getOrderDetails(orderId: number): Promise<OrderRecord | null> {
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('A valid order_id is required.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const match = mockOrders.find((record) => record.order.order_id === orderId)
    return match ? cloneOrderRecord(match) : null
  }

  const supabase = getSupabaseClient()
  const { data: order, error } = await supabase
    .from('customer_order')
    .select('*')
    .eq('order_id', orderId)
    .maybeSingle()

  if (error) {
    throw new Error(`Could not load order #${orderId}: ${error.message}`)
  }
  if (!order) {
    return null
  }

  const [hydrated] = await hydrateSupabaseOrders(supabase, [order as CustomerOrder])
  return hydrated ?? null
}

export async function getInventoryItems(): Promise<InventoryListItem[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockInventoryItems.map((item) => ({
      ...item,
      quantity_available: mockInventoryQuantities.get(item.inventory_item_id)
        ?? item.quantity_available,
      opening_stock_remaining: mockOpeningStockQuantities.get(item.inventory_item_id)
        ?? item.quantity_available,
      typical_shelf_life_days: item.typical_shelf_life_days === undefined
        ? (item.category === 'Fresh Stems' ? 7 : null)
        : item.typical_shelf_life_days,
    }))
  }

  const supabase = getSupabaseClient()
  const [inventoryResult, openingStockResult] = await Promise.all([
    supabase
      .from('inventory_item')
      .select('*')
      .order('category')
      .order('item_name'),
    supabase
      .from('inventory_opening_stock')
      .select('inventory_item_id, remaining_quantity'),
  ])

  if (inventoryResult.error) {
    throw new Error(`Could not load inventory: ${inventoryResult.error.message}`)
  }
  if (openingStockResult.error) {
    throw new Error(`Could not load opening stock quantities: ${openingStockResult.error.message}`)
  }

  const openingStockById = new Map(
    (openingStockResult.data ?? []).map((openingStock) => [
      openingStock.inventory_item_id,
      openingStock.remaining_quantity,
    ]),
  )

  return ((inventoryResult.data ?? []) as InventoryItem[]).map((item) => ({
    ...item,
    expires_in_days: null,
    opening_stock_remaining: openingStockById.get(item.inventory_item_id) ?? 0,
    typical_shelf_life_days: item.typical_shelf_life_days === undefined
      ? (item.category === 'Fresh Stems' ? 7 : null)
      : item.typical_shelf_life_days,
  }))
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function hasAtMostTwoDecimalPlaces(value: number): boolean {
  return Number(value.toFixed(2)) === value
}

function parseInventoryBatchMutation(value: unknown): InventoryBatchMutationResult {
  if (!isPlainRecord(value) || !isPlainRecord(value.batch) || !isPlainRecord(value.item)) {
    throw new Error('The stock batch update returned invalid data.')
  }
  const { batch, item } = value
  const batchNumbers = [
    batch.transaction_id,
    batch.inventory_item_id,
    batch.staff_id,
    batch.quantity_changed,
    batch.remaining_quantity,
  ]
  const itemNumbers = [
    item.inventory_item_id,
    item.quantity_available,
    item.reorder_level,
  ]
  if (
    !batchNumbers.every((number) => typeof number === 'number' && Number.isFinite(number))
    || !itemNumbers.every((number) => typeof number === 'number' && Number.isFinite(number))
    || typeof batch.transaction_date !== 'string'
    || typeof item.item_name !== 'string'
    || typeof item.category !== 'string'
    || typeof item.unit !== 'string'
    || item.inventory_item_id !== batch.inventory_item_id
  ) {
    throw new Error('The stock batch update returned invalid data.')
  }

  return {
    batch: {
      transaction_id: batch.transaction_id as number,
      inventory_item_id: batch.inventory_item_id as number,
      staff_id: batch.staff_id as number,
      quantity_changed: batch.quantity_changed as number,
      remaining_quantity: batch.remaining_quantity as number,
      transaction_date: batch.transaction_date,
      expires_at: typeof batch.expires_at === 'string' ? batch.expires_at : null,
    },
    item: {
      inventory_item_id: item.inventory_item_id as number,
      item_name: item.item_name,
      category: item.category,
      unit: item.unit,
      quantity_available: item.quantity_available as number,
      reorder_level: item.reorder_level as number,
      expires_in_days: null,
    },
  }
}

export async function getInventoryRecipeNames(): Promise<Record<number, string[]>> {
  if (!isSupabaseConfigured) {
    const namesByInventoryId: Record<number, string[]> = {}
    Object.entries(mockMaterialsByProduct).forEach(([productId, materials]) => {
      const product = mockProducts.find(
        (candidate) => candidate.product_id === Number(productId),
      )
      if (!product) return
      materials.forEach((material) => {
        const names = namesByInventoryId[material.inventory_item_id] ?? []
        names.push(product.product_name)
        namesByInventoryId[material.inventory_item_id] = names
      })
    })
    return namesByInventoryId
  }

  const supabase = getSupabaseClient()
  const { data: materials, error: materialsError } = await supabase
    .from('product_material')
    .select('inventory_item_id, product_id')
  if (materialsError) {
    throw new Error(`Could not load linked recipes: ${materialsError.message}`)
  }

  const productIds = [...new Set((materials ?? []).map((material) => material.product_id))]
  if (productIds.length === 0) return {}

  const { data: products, error: productsError } = await supabase
    .from('product')
    .select('product_id, product_name')
    .in('product_id', productIds)
  if (productsError) {
    throw new Error(`Could not load linked recipe names: ${productsError.message}`)
  }

  const productNames = new Map(
    (products ?? []).map((product) => [product.product_id, product.product_name]),
  )
  const namesByInventoryId: Record<number, string[]> = {}
  ;(materials ?? []).forEach((material) => {
    const productName = productNames.get(material.product_id)
    if (!productName) return
    const names = namesByInventoryId[material.inventory_item_id] ?? []
    names.push(productName)
    namesByInventoryId[material.inventory_item_id] = names
  })
  return namesByInventoryId
}

export async function createInventoryItem(
  input: NewInventoryItemInput,
): Promise<InventoryItemCreationResult> {
  const name = input.item_name.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 150) {
    throw new Error('An item name of 1 to 150 characters is required.')
  }
  const unit = input.unit.trim()
  if (!unit || unit.length > 20) {
    throw new Error('A unit of 1 to 20 characters is required.')
  }
  if (input.category !== 'Fresh Stems' && input.category !== 'Materials') {
    throw new Error('Choose Fresh Stems or Materials.')
  }
  const quantities = [input.starting_quantity, input.reorder_level, input.unit_cost]
  if (quantities.some((value) => (
    !Number.isFinite(value)
    || value < 0
    || value > MAX_INVENTORY_AMOUNT
    || !hasAtMostTwoDecimalPlaces(value)
  ))) {
    throw new Error('Starting quantity, low-stock level, and unit cost must be non-negative with at most two decimal places.')
  }
  const normalizedName = name.toLowerCase()
  const isDuplicateInMock = mockInventoryItems.some(
    (item) => item.item_name.trim().toLowerCase() === normalizedName,
  )
  if (!isSupabaseConfigured && isDuplicateInMock) {
    throw new Error(`An inventory item named "${name}" already exists.`)
  }

  if (!input.received_date) {
    throw new Error('Enter the date received for starting stock.')
  }
  if (input.category === 'Fresh Stems' && !input.expiry_date) {
    throw new Error('Enter an expiry date for fresh-stem starting stock.')
  }
  if (input.category === 'Materials' && input.expiry_date) {
    throw new Error('Expiry dates are only supported for fresh stems.')
  }
  const isValidDate = (value: string | null): value is string => (
    value !== null
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(new Date(`${value}T00:00:00Z`).getTime())
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  )
  if (
    (!isValidDate(input.received_date)
      || (input.category === 'Fresh Stems' && (
        !isValidDate(input.expiry_date)
        || input.expiry_date < input.received_date
        || input.expiry_date < new Date().toLocaleDateString('en-CA', {
          timeZone: MANILA_TIME_ZONE,
        })
      ))
      || input.received_date > new Date().toLocaleDateString('en-CA', {
        timeZone: MANILA_TIME_ZONE,
      }))
  ) {
    throw new Error('Use a received date no later than today and a valid fresh-stem expiry date.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const inventoryItemId = Math.max(
      0,
      ...mockInventoryItems.map((item) => item.inventory_item_id),
    ) + 1
    const expiresAt = input.category === 'Fresh Stems' && input.expiry_date
      ? new Date(`${input.expiry_date}T23:59:59+08:00`).toISOString()
      : null
    const item: InventoryListItem = {
      inventory_item_id: inventoryItemId,
      item_name: name,
      category: input.category,
      unit,
      quantity_available: input.starting_quantity,
      reorder_level: input.reorder_level,
      unit_cost: input.unit_cost,
      expires_in_days: null,
      typical_shelf_life_days: input.category === 'Fresh Stems' ? 7 : null,
      opening_stock_remaining: 0,
    }
    mockInventoryItems.push(item)
    mockInventoryQuantities.set(inventoryItemId, input.starting_quantity)
    mockOpeningStockQuantities.set(inventoryItemId, 0)
    if (input.starting_quantity === 0) {
      notifyCatalogUpdated()
      return { item: { ...item }, batch: null }
    }

    const transactionDate = `${input.received_date}T00:00:00.000Z`
    const transactionId = Math.max(0, ...mockInventoryTransactions.map((row) => row.transaction_id)) + 1
    const staffId = 1
    const transaction: InventoryTransaction = {
      transaction_id: transactionId,
      inventory_item_id: inventoryItemId,
      staff_id: staffId,
      order_id: null,
      transaction_type: 'Restock',
      quantity_changed: input.starting_quantity,
      transaction_date: transactionDate,
      expires_at: expiresAt,
    }
    mockInventoryTransactions.unshift(transaction)
    mockRestockBatchRemaining.set(transactionId, input.starting_quantity)
    notifyCatalogUpdated()
    return {
      item: { ...item },
      batch: {
        transaction_id: transactionId,
        inventory_item_id: inventoryItemId,
        staff_id: staffId,
        quantity_changed: input.starting_quantity,
        remaining_quantity: input.starting_quantity,
        transaction_date: transactionDate,
        expires_at: expiresAt,
      },
    }
  }

  const staffId = input.starting_quantity > 0 ? await getFirstStaffId() : null
  const { data, error } = await getSupabaseClient().rpc('create_inventory_item_with_starting_stock', {
    p_item_name: name,
    p_category: input.category,
    p_unit: unit,
    p_starting_quantity: input.starting_quantity,
    p_reorder_level: input.reorder_level,
    p_unit_cost: input.unit_cost,
    p_received_date: input.received_date,
    p_expiry_date: input.expiry_date,
    p_staff_id: staffId,
  })
  if (error) {
    if (error.code === '23505') {
      throw new Error('An item with that name already exists.')
    }
    throw new Error(`Could not add the inventory item: ${error.message}`)
  }
  if (!isPlainRecord(data) || !isPlainRecord(data.item)) {
    throw new Error('The inventory item update returned invalid data.')
  }
  const itemData = data.item
  const inventoryItemId = itemData.inventory_item_id
  const quantityAvailable = itemData.quantity_available
  const reorderLevel = itemData.reorder_level
  const unitCost = itemData.unit_cost
  const batchData = data.batch
  if (
    typeof inventoryItemId !== 'number'
    || !Number.isFinite(inventoryItemId)
    || typeof quantityAvailable !== 'number'
    || !Number.isFinite(quantityAvailable)
    || typeof reorderLevel !== 'number'
    || !Number.isFinite(reorderLevel)
    || typeof unitCost !== 'number'
    || !Number.isFinite(unitCost)
    || typeof itemData.item_name !== 'string'
    || typeof itemData.category !== 'string'
    || typeof itemData.unit !== 'string'
  ) {
    throw new Error('The inventory item update returned invalid data.')
  }
  const item: InventoryListItem = {
    inventory_item_id: inventoryItemId,
    item_name: itemData.item_name,
    category: itemData.category,
    unit: itemData.unit,
    quantity_available: quantityAvailable,
    reorder_level: reorderLevel,
    unit_cost: unitCost,
    expires_in_days: null,
    typical_shelf_life_days: input.category === 'Fresh Stems' ? 7 : null,
    opening_stock_remaining: 0,
  }
  if (batchData === null) {
    notifyCatalogUpdated()
    return { item, batch: null }
  }
  if (!isPlainRecord(batchData)) {
    throw new Error('The inventory item update returned invalid stock batch data.')
  }
  const parsedBatch = parseInventoryBatchMutation({ batch: batchData, item: itemData })
  notifyCatalogUpdated()
  return { item, batch: parsedBatch.batch }
}

export async function getInventoryRestockBatches(): Promise<InventoryRestockBatch[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockInventoryTransactions
      .filter((transaction) => transaction.transaction_type === 'Restock')
      .map((transaction) => ({
        transaction_id: transaction.transaction_id,
        inventory_item_id: transaction.inventory_item_id,
        staff_id: transaction.staff_id,
        quantity_changed: transaction.quantity_changed,
        remaining_quantity: mockRestockBatchRemaining.get(transaction.transaction_id)
          ?? transaction.quantity_changed,
        transaction_date: transaction.transaction_date,
        expires_at: transaction.expires_at,
      }))
      .sort((first, second) => first.transaction_date.localeCompare(second.transaction_date))
  }

  const { data, error } = await getSupabaseClient()
    .from('inventory_transaction')
    .select('transaction_id, inventory_item_id, staff_id, quantity_changed, remaining_quantity, transaction_date, expires_at')
    .eq('transaction_type', 'Restock')
    .order('transaction_date', { ascending: true })

  if (error) {
    throw new Error(`Could not load stock batches: ${error.message}`)
  }

  return (data ?? []).map((row) => {
    if (typeof row.remaining_quantity !== 'number') {
      throw new Error(
        'FIFO batch tracking is not initialized. Apply database/stock_waste_undo.sql before using stock logs.',
      )
    }
    return {
      transaction_id: row.transaction_id,
      inventory_item_id: row.inventory_item_id,
      staff_id: row.staff_id,
      quantity_changed: row.quantity_changed,
      remaining_quantity: row.remaining_quantity,
      transaction_date: row.transaction_date,
      expires_at: typeof row.expires_at === 'string' ? row.expires_at : null,
    }
  })
}

export async function createInventoryRestockBatches(
  batches: RestockBatchInput[],
): Promise<InventoryBatchMutationResult[]> {
  if (batches.length === 0) throw new Error('Add at least one stock batch.')
  const today = new Date().toLocaleDateString('en-CA', { timeZone: MANILA_TIME_ZONE })
  const isValidDate = (value: string | null | undefined): value is string => (
    typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(new Date(`${value}T00:00:00Z`).getTime())
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  )
  batches.forEach((batch) => {
    if (
      !Number.isInteger(batch.inventory_item_id)
      || batch.inventory_item_id <= 0
      || !Number.isFinite(batch.quantity)
      || batch.quantity <= 0
      || batch.quantity > MAX_INVENTORY_AMOUNT
      || !hasAtMostTwoDecimalPlaces(batch.quantity)
      || (batch.expires_in_days !== null
        && (!Number.isInteger(batch.expires_in_days) || batch.expires_in_days <= 0))
      || (batch.unit_cost !== undefined && batch.unit_cost !== null && (
        !Number.isFinite(batch.unit_cost)
        || batch.unit_cost < 0
        || batch.unit_cost > MAX_INVENTORY_AMOUNT
        || !hasAtMostTwoDecimalPlaces(batch.unit_cost)
      ))
    ) {
      throw new Error('Each stock batch needs a positive quantity and a valid optional shelf life.')
    }
    if (
      !isValidDate(batch.received_date)
      || batch.received_date > today
      || (batch.expiry_date !== undefined && batch.expiry_date !== null
        && (!isValidDate(batch.expiry_date)
          || batch.expiry_date < batch.received_date
          || batch.expiry_date < today))
      || (batch.expiry_date && batch.expires_in_days !== null)
    ) {
      throw new Error('Each stock batch needs valid received and expiry dates.')
    }
  })

  if (!isSupabaseConfigured) {
    const stagedItemIds = new Set<number>()
    batches.forEach((batch) => {
      if (stagedItemIds.has(batch.inventory_item_id)) {
        throw new Error('An inventory item can only be staged once per stock submission.')
      }
      stagedItemIds.add(batch.inventory_item_id)
      const item = mockInventoryItems.find(
        (candidate) => candidate.inventory_item_id === batch.inventory_item_id,
      )
      if (!item) {
        throw new Error(`Inventory item ${batch.inventory_item_id} does not exist in demo data.`)
      }
      if (item.category === 'Fresh Stems' && !batch.expiry_date) {
        throw new Error(`Enter an expiry date for ${item.item_name}.`)
      }
      if (item.category === 'Materials' && batch.expiry_date) {
        throw new Error(`Expiry dates are only supported for fresh stems (${item.item_name}).`)
      }
    })
    const results: InventoryBatchMutationResult[] = []
    try {
      for (const batch of batches) {
        const result = await createInventoryRestockBatch(batch.inventory_item_id, batch.quantity)
        const receivedAt = batch.received_date
          ? `${batch.received_date}T00:00:00.000Z`
          : result.batch.transaction_date
        const expiration = batch.expiry_date
          ? new Date(`${batch.expiry_date}T23:59:59+08:00`).toISOString()
          : batch.expires_in_days === null
            ? null
            : new Date(Date.now() + batch.expires_in_days * 86400000).toISOString()
        result.batch.transaction_date = receivedAt
        result.batch.expires_at = expiration
        const transaction = mockInventoryTransactions.find(
          (candidate) => candidate.transaction_id === result.batch.transaction_id,
        )
        if (transaction) {
          transaction.transaction_date = receivedAt
          transaction.expires_at = expiration
        }
        if (batch.unit_cost !== undefined && batch.unit_cost !== null) {
          result.item.unit_cost = batch.unit_cost
        }
        results.push(result)
      }
      results.forEach((result) => {
        const item = mockInventoryItems.find(
          (candidate) => candidate.inventory_item_id === result.item.inventory_item_id,
        )
        if (item) item.unit_cost = result.item.unit_cost
      })
      notifyCatalogUpdated()
      return results
    } catch (error) {
      for (const result of results.reverse()) {
        await deleteInventoryRestockBatch(result.batch.transaction_id)
      }
      throw error
    }
  }

  const staffId = await getFirstStaffId()
  const { data, error } = await getSupabaseClient().rpc('create_inventory_restock_batches', {
    p_batches: batches,
    p_staff_id: staffId,
  })
  if (error) {
    throw new Error(`Could not log the stock batches: ${error.message}`)
  }
  if (!Array.isArray(data)) {
    throw new Error('The stock batch update returned invalid data.')
  }
  notifyCatalogUpdated()
  return data.map(parseInventoryBatchMutation)
}

export async function undoInventoryRestockSubmission(transactionIds: number[]): Promise<void> {
  if (transactionIds.length === 0 || transactionIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    throw new Error('Valid stock batch transaction IDs are required to undo this submission.')
  }
  if (!isSupabaseConfigured) {
    const uniqueIds = new Set(transactionIds)
    if (uniqueIds.size !== transactionIds.length) {
      throw new Error('A stock batch transaction_id cannot be repeated.')
    }
    const batches = transactionIds.map((transactionId) => {
      const transaction = mockInventoryTransactions.find(
        (candidate) => candidate.transaction_id === transactionId
          && candidate.transaction_type === 'Restock',
      )
      if (!transaction) throw new Error(`Stock batch ${transactionId} does not exist in demo data.`)
      const remaining = mockRestockBatchRemaining.get(transactionId) ?? transaction.quantity_changed
      if (remaining !== transaction.quantity_changed) {
        throw new Error('A submitted stock batch has already been used and cannot be undone.')
      }
      return transaction
    })
    const totalsByItem = new Map<number, number>()
    batches.forEach((batch) => totalsByItem.set(
      batch.inventory_item_id,
      (totalsByItem.get(batch.inventory_item_id) ?? 0) + batch.quantity_changed,
    ))
    totalsByItem.forEach((quantity, inventoryItemId) => {
      const item = mockInventoryItems.find((candidate) => candidate.inventory_item_id === inventoryItemId)
      const available = mockInventoryQuantities.get(inventoryItemId) ?? item?.quantity_available ?? 0
      if (available < quantity) {
        throw new Error(`Available stock is inconsistent for inventory item ${inventoryItemId}.`)
      }
    })
    for (const transactionId of [...transactionIds].reverse()) {
      await deleteInventoryRestockBatch(transactionId)
    }
    notifyCatalogUpdated()
    return
  }
  const { error } = await getSupabaseClient().rpc('undo_inventory_restock_submission', {
    p_transaction_ids: transactionIds,
  })
  if (error) {
    throw new Error(`Could not undo the stock submission: ${error.message}`)
  }
  notifyCatalogUpdated()
}

export async function createInventoryRestockBatch(
  inventoryItemId: number,
  quantity: number,
): Promise<InventoryBatchMutationResult> {
  if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0) {
    throw new Error('A valid inventory_item_id is required.')
  }
  if (
    !Number.isFinite(quantity)
    || quantity <= 0
    || quantity > MAX_INVENTORY_AMOUNT
    || !hasAtMostTwoDecimalPlaces(quantity)
  ) {
    throw new Error('Restock quantity must be greater than zero with at most two decimal places.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const item = mockInventoryItems.find((candidate) => candidate.inventory_item_id === inventoryItemId)
    if (!item) {
      throw new Error(`Inventory item ${inventoryItemId} does not exist in the demo data.`)
    }
    const transactionDate = new Date().toISOString()
    const transactionId = Math.max(0, ...mockInventoryTransactions.map((row) => row.transaction_id)) + 1
    const staffId = 1
    const updatedQuantity = (mockInventoryQuantities.get(inventoryItemId) ?? item.quantity_available) + quantity
    mockInventoryQuantities.set(inventoryItemId, updatedQuantity)
    item.quantity_available = updatedQuantity
    mockInventoryTransactions.unshift({
      transaction_id: transactionId,
      inventory_item_id: inventoryItemId,
      staff_id: staffId,
      order_id: null,
      transaction_type: 'Restock',
      quantity_changed: quantity,
      transaction_date: transactionDate,
    })
    mockRestockBatchRemaining.set(transactionId, quantity)
    notifyCatalogUpdated()
    return {
      batch: {
        transaction_id: transactionId,
        inventory_item_id: inventoryItemId,
        staff_id: staffId,
        quantity_changed: quantity,
        remaining_quantity: quantity,
        transaction_date: transactionDate,
      },
      item: { ...item },
    }
  }

  const staffId = await getFirstStaffId()
  const { data, error } = await getSupabaseClient().rpc('restock_inventory_batch', {
    p_inventory_item_id: inventoryItemId,
    p_quantity: quantity,
    p_staff_id: staffId,
  })
  if (error) {
    throw new Error(`Could not log the stock batch: ${error.message}`)
  }
  const parsed = parseInventoryBatchMutation(data)
  notifyCatalogUpdated()
  return parsed
}

export async function deleteInventoryRestockBatch(
  transactionId: number,
): Promise<InventoryBatchMutationResult> {
  if (!Number.isInteger(transactionId) || transactionId <= 0) {
    throw new Error('A valid stock batch transaction_id is required.')
  }

  if (!isSupabaseConfigured) {
    const index = mockInventoryTransactions.findIndex(
      (transaction) => transaction.transaction_id === transactionId
        && transaction.transaction_type === 'Restock',
    )
    if (index < 0) {
      throw new Error(`Stock batch ${transactionId} does not exist in the demo data.`)
    }
    const transaction = mockInventoryTransactions[index]
    const item = mockInventoryItems.find(
      (candidate) => candidate.inventory_item_id === transaction.inventory_item_id,
    )
    if (!item) {
      throw new Error('The stock batch inventory item no longer exists.')
    }
    const currentQuantity = mockInventoryQuantities.get(item.inventory_item_id)
      ?? item.quantity_available
    const remainingQuantity = mockRestockBatchRemaining.get(transactionId) ?? transaction.quantity_changed
    if (remainingQuantity !== transaction.quantity_changed) {
      throw new Error('This stock batch has already been used and cannot be safely deleted.')
    }
    if (currentQuantity < transaction.quantity_changed) {
      throw new Error('Available stock is inconsistent with this batch; it cannot be safely deleted.')
    }
    mockInventoryTransactions.splice(index, 1)
    mockRestockBatchRemaining.delete(transactionId)
    const updatedQuantity = currentQuantity - transaction.quantity_changed
    mockInventoryQuantities.set(item.inventory_item_id, updatedQuantity)
    item.quantity_available = updatedQuantity
    notifyCatalogUpdated()
    return {
      batch: {
        transaction_id: transaction.transaction_id,
        inventory_item_id: transaction.inventory_item_id,
        staff_id: transaction.staff_id,
        quantity_changed: transaction.quantity_changed,
        remaining_quantity: remainingQuantity,
        transaction_date: transaction.transaction_date,
      },
      item: { ...item },
    }
  }

  const { data, error } = await getSupabaseClient().rpc('delete_inventory_restock_batch', {
    p_transaction_id: transactionId,
  })
  if (error) {
    throw new Error(`Could not delete the stock batch: ${error.message}`)
  }
  const parsed = parseInventoryBatchMutation(data)
  notifyCatalogUpdated()
  return parsed
}

export async function deleteInventoryItem(inventoryItemId: number): Promise<void> {
  if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0) {
    throw new Error('A valid inventory_item_id is required to delete an inventory item.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const index = mockInventoryItems.findIndex(
      (item) => item.inventory_item_id === inventoryItemId,
    )
    if (index < 0) {
      throw new Error(`Inventory item ${inventoryItemId} does not exist in the demo data.`)
    }
    const item = mockInventoryItems[index]
    const currentQuantity = mockInventoryQuantities.get(inventoryItemId) ?? item.quantity_available
    if (currentQuantity > 0) {
      throw new Error('Only unused items with 0 stock can be permanently deleted.')
    }
    const usedInActiveRecipe = mockProducts.some((product) => (
      product.active
      && (mockMaterialsByProduct[product.product_id] ?? []).some(
        (material) => material.inventory_item_id === inventoryItemId,
      )
    ))
    if (usedInActiveRecipe) {
      throw new Error(`Cannot delete "${item.item_name}" because it is used in an active recipe.`)
    }
    mockInventoryItems.splice(index, 1)
    mockInventoryQuantities.delete(inventoryItemId)
    mockOpeningStockQuantities.delete(inventoryItemId)
    notifyCatalogUpdated()
    return
  }

  const { error } = await getSupabaseClient().rpc('delete_inventory_item', {
    p_inventory_item_id: inventoryItemId,
  })
  if (error) {
    throw new Error(error.message)
  }
  notifyCatalogUpdated()
}

export async function restoreInventoryRestockBatch(
  batch: InventoryRestockBatch,
): Promise<InventoryBatchMutationResult> {
  if (
    !Number.isInteger(batch.inventory_item_id)
    || batch.inventory_item_id <= 0
    || !Number.isFinite(batch.quantity_changed)
    || batch.quantity_changed <= 0
    || !Number.isInteger(batch.staff_id)
    || batch.staff_id <= 0
    || !Number.isFinite(new Date(batch.transaction_date).getTime())
    || (batch.expires_at != null && !Number.isFinite(new Date(batch.expires_at).getTime()))
  ) {
    throw new Error('The stock batch cannot be restored because its saved details are invalid.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const item = mockInventoryItems.find(
      (candidate) => candidate.inventory_item_id === batch.inventory_item_id,
    )
    if (!item) {
      throw new Error(`Inventory item ${batch.inventory_item_id} does not exist in the demo data.`)
    }
    const transactionId = Math.max(0, ...mockInventoryTransactions.map((row) => row.transaction_id)) + 1
    const updatedQuantity = (mockInventoryQuantities.get(item.inventory_item_id) ?? item.quantity_available)
      + batch.quantity_changed
    mockInventoryQuantities.set(item.inventory_item_id, updatedQuantity)
    item.quantity_available = updatedQuantity
    mockInventoryTransactions.unshift({
      transaction_id: transactionId,
      inventory_item_id: batch.inventory_item_id,
      staff_id: batch.staff_id,
      order_id: null,
      transaction_type: 'Restock',
      quantity_changed: batch.quantity_changed,
      transaction_date: batch.transaction_date,
      expires_at: batch.expires_at ?? null,
    })
    mockRestockBatchRemaining.set(transactionId, batch.quantity_changed)
    notifyCatalogUpdated()
    return {
      batch: { ...batch, transaction_id: transactionId, remaining_quantity: batch.quantity_changed },
      item: { ...item },
    }
  }

  const { data, error } = await getSupabaseClient().rpc('restore_inventory_restock_batch', {
    p_inventory_item_id: batch.inventory_item_id,
    p_quantity: batch.quantity_changed,
    p_transaction_date: batch.transaction_date,
    p_staff_id: batch.staff_id,
    p_expires_at: batch.expires_at ?? null,
  })
  if (error) {
    throw new Error(`Could not restore the stock batch: ${error.message}`)
  }
  const parsed = parseInventoryBatchMutation(data)
  notifyCatalogUpdated()
  return parsed
}

export async function getRecipeInventoryOptions(): Promise<InventoryListItem[]> {
  if (!isSupabaseConfigured) {
    return mockInventoryItems.map((item) => ({
      ...item,
      quantity_available: mockInventoryQuantities.get(item.inventory_item_id)
        ?? item.quantity_available,
    }))
  }

  return getInventoryItems()
}

function calculateCanMake(materials: RecipeMaterialRecord[]): number {
  if (materials.length === 0) return 0
  return Math.max(
    0,
    Math.min(
      ...materials.map((material) => Math.floor(
        material.quantity_available / material.quantity_required,
      )),
    ),
  )
}

export async function getRecipes(): Promise<RecipeRecord[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockProducts
      .filter((product) => (
        product.active && product.product_type.trim().toLowerCase() !== 'add-on'
      ))
      .map((product) => {
        const materials = (mockMaterialsByProduct[product.product_id] ?? []).map((material) => {
          const inventoryItem = mockInventoryItems.find(
            (item) => item.inventory_item_id === material.inventory_item_id,
          )
          return {
            inventory_item_id: material.inventory_item_id,
            item_name: material.item_name,
            unit: inventoryItem?.unit ?? 'units',
            quantity_required: material.quantity_required,
            quantity_available: mockInventoryQuantities.get(material.inventory_item_id)
              ?? material.quantity_available,
          }
        })

        return {
          product: { ...product },
          materials,
          can_make: calculateCanMake(materials),
        }
      })
      .sort((first, second) => first.can_make - second.can_make)
  }

  const supabase = getSupabaseClient()
  const productRows: Product[] = []
  for (let offset = 0; ; offset += SUPABASE_PAGE_SIZE) {
    const { data: products, error: productsError } = await supabase
      .from('product')
      .select('*')
      .eq('active', true)
      .neq('product_type', ADD_ON_PRODUCT_TYPE)
      .order('product_name')
      .range(offset, offset + SUPABASE_PAGE_SIZE - 1)

    if (productsError) {
      throw new Error(`Could not load recipes: ${productsError.message}`)
    }
    const page = (products ?? []) as Product[]
    productRows.push(...page)
    if (page.length < SUPABASE_PAGE_SIZE) break
  }
  if (!productRows.length) {
    return []
  }

  const productIds = productRows.map((product) => product.product_id)
  const materialRows: ProductMaterial[] = []
  for (const productIdChunk of chunkArray(productIds, 100)) {
    for (let offset = 0; ; offset += SUPABASE_PAGE_SIZE) {
      const { data: productMaterials, error: materialsError } = await supabase
        .from('product_material')
        .select('*')
        .in('product_id', productIdChunk)
        .order('product_id')
        .order('inventory_item_id')
        .range(offset, offset + SUPABASE_PAGE_SIZE - 1)

      if (materialsError) {
        throw new Error(`Could not load recipe materials: ${materialsError.message}`)
      }
      const page = (productMaterials ?? []) as ProductMaterial[]
      materialRows.push(...page)
      if (page.length < SUPABASE_PAGE_SIZE) break
    }
  }

  const inventoryIds = [...new Set(materialRows.map((material) => material.inventory_item_id))]
  const inventoryItems: Pick<
    InventoryItem,
    'inventory_item_id' | 'item_name' | 'unit' | 'quantity_available'
  >[] = []
  for (const inventoryIdChunk of chunkArray(inventoryIds, 200)) {
    const { data, error: inventoryError } = await supabase
      .from('inventory_item')
      .select('inventory_item_id, item_name, unit, quantity_available')
      .in('inventory_item_id', inventoryIdChunk)

    if (inventoryError) {
      throw new Error(`Could not load recipe inventory: ${inventoryError.message}`)
    }
    inventoryItems.push(
      ...((data ?? []) as Pick<
        InventoryItem,
        'inventory_item_id' | 'item_name' | 'unit' | 'quantity_available'
      >[]),
    )
  }

  const inventoryById = new Map(
    inventoryItems.map((item) => [item.inventory_item_id, item]),
  )
  const materialsByProduct = new Map<number, RecipeMaterialRecord[]>()
  for (const material of materialRows) {
    const inventoryItem = inventoryById.get(material.inventory_item_id)
    if (!inventoryItem) {
      throw new Error(`Inventory item ${material.inventory_item_id} for a recipe was not found.`)
    }

    const recipeMaterials = materialsByProduct.get(material.product_id) ?? []
    recipeMaterials.push({
      inventory_item_id: material.inventory_item_id,
      item_name: inventoryItem.item_name,
      unit: inventoryItem.unit,
      quantity_required: material.quantity_required,
      quantity_available: inventoryItem.quantity_available,
    })
    materialsByProduct.set(material.product_id, recipeMaterials)
  }

  return productRows.map((product) => {
    const materials = materialsByProduct.get(product.product_id) ?? []
    return { product, materials, can_make: calculateCanMake(materials) }
  }).sort((first, second) => first.can_make - second.can_make)
}

function validateRecipeInput(recipe: RecipeInput): RecipeInput {
  const productName = recipe.product_name.trim()
  const productType = recipe.product_type.trim()
  const productDescription = recipe.product_desc.trim()

  if (!productName || productName.length > 150) {
    throw new Error('Recipe name is required and must be at most 150 characters.')
  }
  if (!productType || productType.length > 40) {
    throw new Error('Recipe type is required and must be at most 40 characters.')
  }
  if (!Number.isFinite(recipe.selling_price) || recipe.selling_price < 0
    || Math.round(recipe.selling_price * 100) !== recipe.selling_price * 100) {
    throw new Error('Price must be a non-negative amount with at most two decimal places.')
  }
  if (productDescription.length > 550) {
    throw new Error('Description must be at most 550 characters.')
  }
  if (recipe.materials.length === 0) {
    throw new Error('A recipe must include at least one flower or material.')
  }

  const materialIds = new Set<number>()
  for (const material of recipe.materials) {
    if (!Number.isInteger(material.inventory_item_id) || material.inventory_item_id <= 0) {
      throw new Error('Each recipe material must reference an inventory item.')
    }
    if (materialIds.has(material.inventory_item_id)) {
      throw new Error('Each inventory item can only appear once in a recipe.')
    }
    materialIds.add(material.inventory_item_id)
    if (!Number.isFinite(material.quantity_required) || material.quantity_required <= 0
      || Math.round(material.quantity_required * 100) !== material.quantity_required * 100) {
      throw new Error('Material quantities must be positive with at most two decimal places.')
    }
  }

  return {
    ...recipe,
    product_name: productName,
    product_type: productType,
    product_desc: productDescription,
  }
}

export async function getOrderProducts(): Promise<Product[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockProducts
      .filter((product) => (
        product.active && product.product_type.trim().toLowerCase() !== 'add-on'
      ))
      .map((product) => ({ ...product }))
  }

  const supabase = getSupabaseClient()
  const products: Product[] = []
  for (let offset = 0; ; offset += SUPABASE_PAGE_SIZE) {
    const { data, error } = await supabase
      .from('product')
      .select('*')
      .eq('active', true)
      .neq('product_type', ADD_ON_PRODUCT_TYPE)
      .order('product_name')
      .range(offset, offset + SUPABASE_PAGE_SIZE - 1)

    if (error) {
      throw new Error(`Could not load products for a new order: ${error.message}`)
    }
    const page = (data ?? []) as Product[]
    products.push(...page)
    if (page.length < SUPABASE_PAGE_SIZE) break
  }

  return products
}

export async function uploadRecipeImage(file: File): Promise<string> {
  const validation = validateRecipeImageFile(file)
  if (!validation.ok) {
    throw new Error(validation.error)
  }

  if (!isSupabaseConfigured) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.onerror = () => reject(new Error('Could not read the selected recipe photo.'))
      reader.readAsDataURL(file)
    })
  }

  const bucket = getSupabaseClient().storage.from('recipe-images')
  const path = createSafeImageStoragePath(validation.extension)
  const { error } = await bucket.upload(path, file, {
    upsert: false,
    contentType: file.type,
  })
  if (error) throw new Error(`Could not upload recipe photo: ${error.message}`)
  return bucket.getPublicUrl(path).data.publicUrl
}

export async function saveRecipe(
  recipeId: number | null,
  recipeInput: RecipeInput,
): Promise<number> {
  if (recipeId !== null && (!Number.isInteger(recipeId) || recipeId <= 0)) {
    throw new Error('A valid product_id is required to edit a recipe.')
  }
  const recipe = validateRecipeInput(recipeInput)

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const existing = recipeId === null
      ? undefined
      : mockProducts.find((product) => product.product_id === recipeId && product.active)
    if (recipeId !== null && !existing) {
      throw new Error(`Recipe ${recipeId} does not exist in the demo data.`)
    }

    const productId = recipeId
      ?? Math.max(0, ...mockProducts.map((product) => product.product_id)) + 1
    const inventoryById = new Map(
      mockInventoryItems.map((item) => [item.inventory_item_id, item]),
    )
    const materials = recipe.materials.map((material) => {
      const inventory = inventoryById.get(material.inventory_item_id)
      if (!inventory) {
        throw new Error(`Inventory item ${material.inventory_item_id} does not exist in the demo data.`)
      }
      return {
        inventory_item_id: material.inventory_item_id,
        item_name: inventory.item_name,
        quantity_required: material.quantity_required,
        quantity_available: mockInventoryQuantities.get(material.inventory_item_id)
          ?? inventory.quantity_available,
      }
    })
    const product: MockProduct = {
      product_id: productId,
      product_name: recipe.product_name,
      product_type: recipe.product_type,
      selling_price: recipe.selling_price,
      product_desc: recipe.product_desc,
      image_url: recipe.image_url === undefined ? existing?.image_url ?? null : recipe.image_url,
      active: true,
    }

    if (existing) {
      Object.assign(existing, product)
    } else {
      mockProducts.push(product)
    }
    mockMaterialsByProduct[productId] = materials
    notifyCatalogUpdated()
    return productId
  }

  const { data, error } = await getSupabaseClient().rpc('save_product_recipe', {
    p_product_id: recipeId,
    p_product_name: recipe.product_name,
    p_product_type: recipe.product_type,
    p_selling_price: recipe.selling_price,
    p_product_desc: recipe.product_desc,
    p_materials: recipe.materials,
    p_image_url: recipe.image_url ?? null,
  })

  if (error) {
    throw new Error(`Could not save recipe: ${error.message}`)
  }
  if (typeof data !== 'number') {
    throw new Error('The recipe save completed without returning a product_id.')
  }
  notifyCatalogUpdated()
  return data
}

export async function deleteRecipe(recipeId: number): Promise<void> {
  if (!Number.isInteger(recipeId) || recipeId <= 0) {
    throw new Error('A valid product_id is required to delete a recipe.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const product = mockProducts.find(
      (candidate) => candidate.product_id === recipeId && candidate.active,
    )
    if (!product) {
      throw new Error(`Recipe ${recipeId} does not exist in the demo data.`)
    }
    product.active = false
    notifyCatalogUpdated()
    return
  }

  const { error } = await getSupabaseClient().rpc('archive_product_recipe', {
    p_product_id: recipeId,
  })
  if (error) {
    throw new Error(`Could not delete recipe: ${error.message}`)
  }
  notifyCatalogUpdated()
}

export async function getAddOns(): Promise<AddOnItem[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockAddOns
      .filter((addOn) => addOn.active)
      .map(({ add_on_id, name, price, description }) => ({
        add_on_id,
        name,
        price,
        description,
      }))
      .sort((first, second) => first.name.localeCompare(second.name))
  }

  const supabase = getSupabaseClient()
  const { data, error } = await supabase
    .from('product')
    .select('product_id, product_name, selling_price, product_desc, active')
    .eq('product_type', ADD_ON_PRODUCT_TYPE)
    .order('product_name')

  if (error) {
    throw new Error(`Could not load add-ons: ${error.message}`)
  }

  const rows = (data ?? []) as Array<{
    product_id: number
    product_name: string
    selling_price: number
    product_desc: string
    active: boolean
  }>

  if (rows.length === 0) {
    const defaults = [
      {
        product_name: 'Greeting Card',
        product_type: ADD_ON_PRODUCT_TYPE,
        selling_price: 50,
        product_desc: 'Personalized message card',
        active: true,
      },
      {
        product_name: 'Satin Ribbon',
        product_type: ADD_ON_PRODUCT_TYPE,
        selling_price: 25,
        product_desc: 'Premium satin wrap ribbon',
        active: true,
      },
    ]
    const { data: inserted, error: seedError } = await supabase
      .from('product')
      .insert(defaults)
      .select('product_id, product_name, selling_price, product_desc')
      .order('product_name')

    if (seedError) {
      throw new Error(`Could not initialize default add-ons: ${seedError.message}`)
    }
    return ((inserted ?? []) as Array<{
      product_id: number
      product_name: string
      selling_price: number
      product_desc: string
    }>).map((row) => ({
      add_on_id: row.product_id,
      name: row.product_name,
      price: Number(row.selling_price),
      description: row.product_desc ?? '',
    }))
  }

  return rows
    .filter((row) => row.active)
    .map((row) => ({
      add_on_id: row.product_id,
      name: row.product_name,
      price: Number(row.selling_price),
      description: row.product_desc ?? '',
    }))
}

export async function createAddOn(input: NewAddOnInput): Promise<AddOnItem> {
  const name = input.name.trim().replace(/\s+/g, ' ')
  if (!name || name.length > 150) {
    throw new Error('An add-on name of 1 to 150 characters is required.')
  }
  if (
    !Number.isFinite(input.price)
    || input.price < 0
    || input.price > MAX_INVENTORY_AMOUNT
    || !hasAtMostTwoDecimalPlaces(input.price)
  ) {
    throw new Error('Add-on price must be non-negative with at most two decimal places.')
  }
  const description = (input.description ?? '').trim()
  if (description.length > 250) {
    throw new Error('Add-on description must be 250 characters or fewer.')
  }

  const normalizedName = name.toLowerCase()
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const existing = mockAddOns.find(
      (candidate) => candidate.name.trim().toLowerCase() === normalizedName,
    )
    if (existing?.active) {
      throw new Error(`An add-on named "${name}" already exists.`)
    }
    if (existing) {
      existing.name = name
      existing.price = input.price
      existing.description = description
      existing.active = true
      notifyCatalogUpdated()
      return {
        add_on_id: existing.add_on_id,
        name: existing.name,
        price: existing.price,
        description: existing.description,
      }
    }
    const addOnId = Math.max(1000, ...mockAddOns.map((candidate) => candidate.add_on_id)) + 1
    const created: MockAddOnRecord = {
      add_on_id: addOnId,
      name,
      price: input.price,
      description,
      active: true,
    }
    mockAddOns.push(created)
    notifyCatalogUpdated()
    return {
      add_on_id: created.add_on_id,
      name: created.name,
      price: created.price,
      description: created.description,
    }
  }

  const supabase = getSupabaseClient()
  const { data: existingRows, error: lookupError } = await supabase
    .from('product')
    .select('product_id, product_name, active')
    .eq('product_type', ADD_ON_PRODUCT_TYPE)

  if (lookupError) {
    throw new Error(`Could not check existing add-ons: ${lookupError.message}`)
  }

  const existingMatch = ((existingRows ?? []) as Array<{
    product_id: number
    product_name: string
    active: boolean
  }>).find((row) => row.product_name.trim().toLowerCase() === normalizedName)

  if (existingMatch?.active) {
    throw new Error(`An add-on named "${name}" already exists.`)
  }

  if (existingMatch) {
    const { data: reactivated, error: updateError } = await supabase
      .from('product')
      .update({
        product_name: name,
        selling_price: input.price,
        product_desc: description,
        active: true,
      })
      .eq('product_id', existingMatch.product_id)
      .eq('product_type', ADD_ON_PRODUCT_TYPE)
      .select('product_id, product_name, selling_price, product_desc')
      .single()

    if (updateError) {
      throw new Error(`Could not add the add-on: ${updateError.message}`)
    }
    notifyCatalogUpdated()
    return {
      add_on_id: reactivated.product_id,
      name: reactivated.product_name,
      price: Number(reactivated.selling_price),
      description: reactivated.product_desc ?? '',
    }
  }

  const { data: inserted, error: insertError } = await supabase
    .from('product')
    .insert({
      product_name: name,
      product_type: ADD_ON_PRODUCT_TYPE,
      selling_price: input.price,
      product_desc: description,
      active: true,
    })
    .select('product_id, product_name, selling_price, product_desc')
    .single()

  if (insertError) {
    throw new Error(`Could not add the add-on: ${insertError.message}`)
  }
  notifyCatalogUpdated()
  return {
    add_on_id: inserted.product_id,
    name: inserted.product_name,
    price: Number(inserted.selling_price),
    description: inserted.product_desc ?? '',
  }
}

export async function deleteAddOn(addOnId: number): Promise<void> {
  if (!Number.isInteger(addOnId) || addOnId <= 0) {
    throw new Error('A valid add_on_id is required to remove an add-on.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const addOn = mockAddOns.find(
      (candidate) => candidate.add_on_id === addOnId && candidate.active,
    )
    if (!addOn) {
      throw new Error(`Add-on ${addOnId} does not exist in the demo data.`)
    }
    addOn.active = false
    notifyCatalogUpdated()
    return
  }

  const { error } = await getSupabaseClient()
    .from('product')
    .update({ active: false })
    .eq('product_id', addOnId)
    .eq('product_type', ADD_ON_PRODUCT_TYPE)

  if (error) {
    throw new Error(`Could not remove add-on: ${error.message}`)
  }
  notifyCatalogUpdated()
}

export async function getWasteLogEntries(): Promise<WasteLogEntry[]> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return mockWasteLogs.map((entry) => {
      const unitCost = entry.unit_cost ?? 0
      return {
        ...entry,
        unit_cost: unitCost,
        waste_cost: entry.quantity_wasted * unitCost,
      }
    })
  }

  const supabase = getSupabaseClient()
  const { data: logs, error: logsError } = await supabase
    .from('waste_log')
    .select('*')
    .order('log_date', { ascending: false })

  if (logsError) {
    throw new Error(`Could not load waste logs: ${logsError.message}`)
  }
  if (!logs?.length) {
    return []
  }

  const logRows = logs as WasteLog[]
  const logIds = logRows.map((log) => log.waste_log_id)
  const { data: logItems, error: itemsError } = await supabase
    .from('waste_log_item')
    .select('*')
    .in('waste_log_id', logIds)

  if (itemsError) {
    throw new Error(`Could not load waste log items: ${itemsError.message}`)
  }

  const itemRows = (logItems ?? []) as WasteLogItem[]
  const inventoryIds = [...new Set(itemRows.map((item) => item.inventory_item_id))]
  const { data: inventory, error: inventoryError } = inventoryIds.length
    ? await supabase
        .from('inventory_item')
        .select('inventory_item_id, item_name, unit, unit_cost')
        .in('inventory_item_id', inventoryIds)
    : { data: [], error: null }

  if (inventoryError) {
    throw new Error(`Could not load waste item names: ${inventoryError.message}`)
  }

  const logById = new Map(logRows.map((log) => [log.waste_log_id, log]))
  const inventoryById = new Map(
    ((inventory ?? []) as (
      Pick<InventoryItem, 'inventory_item_id' | 'item_name' | 'unit'>
      & { unit_cost?: number | null }
    )[])
      .map((item) => [item.inventory_item_id, item]),
  )

  return itemRows.map((item) => {
    const log = logById.get(item.waste_log_id)
    const inventoryItem = inventoryById.get(item.inventory_item_id)
    if (!log || !inventoryItem) {
      throw new Error(`Waste log item ${item.waste_log_item_id} has missing related data.`)
    }
    const unitCost = inventoryItem.unit_cost == null ? 0 : Number(inventoryItem.unit_cost)
    if (!Number.isFinite(unitCost)) {
      throw new Error(`Inventory item ${item.inventory_item_id} has an invalid unit cost.`)
    }

    return {
      waste_log_id: log.waste_log_id,
      waste_log_item_id: item.waste_log_item_id,
      inventory_item_id: item.inventory_item_id,
      staff_id: log.staff_id,
      item_name: inventoryItem.item_name,
      quantity_wasted: item.quantity_wasted,
      unit: inventoryItem.unit,
      unit_cost: unitCost,
      waste_cost: item.quantity_wasted * unitCost,
      waste_reason: item.waste_reason,
      log_date: log.log_date,
      log_notes: log.log_notes,
      source_transaction_id: item.source_transaction_id ?? null,
      source_opening_stock: item.source_opening_stock ?? false,
    }
  })
}

function parseWasteEntry(value: unknown): WasteLogEntry {
  if (!isPlainRecord(value)) {
    throw new Error('The waste entry update returned invalid data.')
  }
  const numericFields = [
    value.waste_log_id,
    value.waste_log_item_id,
    value.inventory_item_id,
    value.staff_id,
    value.quantity_wasted,
  ]
  if (
    !numericFields.every((field) => typeof field === 'number' && Number.isFinite(field))
    || typeof value.item_name !== 'string'
    || typeof value.unit !== 'string'
    || typeof value.waste_reason !== 'string'
    || typeof value.log_date !== 'string'
    || !(typeof value.log_notes === 'string' || value.log_notes === null)
    || !(typeof value.source_transaction_id === 'number'
      || value.source_transaction_id === null
      || value.source_transaction_id === undefined)
    || !(typeof value.source_opening_stock === 'boolean'
      || value.source_opening_stock === undefined)
  ) {
    throw new Error('The waste entry update returned invalid data.')
  }
  const unitCost = value.unit_cost == null ? 0 : Number(value.unit_cost)
  if (!Number.isFinite(unitCost)) {
    throw new Error('The waste entry update returned an invalid unit cost.')
  }
  return {
    waste_log_id: value.waste_log_id as number,
    waste_log_item_id: value.waste_log_item_id as number,
    inventory_item_id: value.inventory_item_id as number,
    staff_id: value.staff_id as number,
    item_name: value.item_name,
    quantity_wasted: value.quantity_wasted as number,
    unit: value.unit,
    unit_cost: unitCost,
    waste_cost: (value.quantity_wasted as number) * unitCost,
    waste_reason: value.waste_reason,
    log_date: value.log_date,
    log_notes: value.log_notes,
    source_transaction_id: typeof value.source_transaction_id === 'number'
      ? value.source_transaction_id
      : null,
    source_opening_stock: value.source_opening_stock === true,
  }
}

export async function logWasteBatches(entries: WasteBatchInput[]): Promise<WasteSubmission> {
  if (entries.length === 0) throw new Error('Choose at least one FIFO batch to log as waste.')
  const sourceKeys = new Set<string>()
  entries.forEach((entry) => {
    const sourceKey = entry.source_opening_stock
      ? `opening-${entry.inventory_item_id}`
      : `batch-${entry.source_transaction_id}`
    if (
      !Number.isInteger(entry.inventory_item_id)
      || entry.inventory_item_id <= 0
      || !Number.isFinite(entry.quantity)
      || entry.quantity <= 0
      || Math.round(entry.quantity * 100) !== entry.quantity * 100
      || !entry.reason.trim()
      || entry.reason.trim().length > 4000
      || (entry.source_opening_stock
        ? entry.source_transaction_id !== null
        : !Number.isInteger(entry.source_transaction_id) || (entry.source_transaction_id ?? 0) <= 0)
      || sourceKeys.has(sourceKey)
    ) {
      throw new Error('Each waste entry needs a unique FIFO batch, positive quantity, and reason.')
    }
    sourceKeys.add(sourceKey)
  })

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const resolved = entries.map((entry) => {
      const item = mockInventoryItems.find(
        (candidate) => candidate.inventory_item_id === entry.inventory_item_id,
      )
      if (!item) throw new Error(`Inventory item ${entry.inventory_item_id} does not exist in demo data.`)
      const remaining = entry.source_opening_stock
        ? mockOpeningStockQuantities.get(entry.inventory_item_id) ?? 0
        : mockRestockBatchRemaining.get(entry.source_transaction_id ?? -1) ?? 0
      if (remaining < entry.quantity) throw new Error(`Insufficient stock in ${item.item_name}'s selected batch.`)
      return { entry, item }
    })
    const totalsByItem = new Map<number, number>()
    resolved.forEach(({ entry }) => totalsByItem.set(
      entry.inventory_item_id,
      (totalsByItem.get(entry.inventory_item_id) ?? 0) + entry.quantity,
    ))
    totalsByItem.forEach((quantity, inventoryItemId) => {
      const item = mockInventoryItems.find((candidate) => candidate.inventory_item_id === inventoryItemId)
      const available = mockInventoryQuantities.get(inventoryItemId) ?? item?.quantity_available ?? 0
      if (available < quantity) {
        throw new Error(`Available stock is inconsistent for inventory item ${inventoryItemId}.`)
      }
    })
    const logId = Math.max(0, ...mockWasteLogs.map((entry) => entry.waste_log_id)) + 1
    const logDate = new Date().toISOString()
    const results = resolved.map(({ entry, item }, index): WasteLogEntry => {
      if (entry.source_opening_stock) {
        mockOpeningStockQuantities.set(
          entry.inventory_item_id,
          (mockOpeningStockQuantities.get(entry.inventory_item_id) ?? 0) - entry.quantity,
        )
      } else {
        const transactionId = entry.source_transaction_id as number
        mockRestockBatchRemaining.set(
          transactionId,
          (mockRestockBatchRemaining.get(transactionId) ?? 0) - entry.quantity,
        )
      }
      const updatedQuantity = (mockInventoryQuantities.get(entry.inventory_item_id)
        ?? item.quantity_available) - entry.quantity
      mockInventoryQuantities.set(entry.inventory_item_id, updatedQuantity)
      item.quantity_available = updatedQuantity
      return {
        waste_log_id: logId,
        waste_log_item_id: Math.max(0, ...mockWasteLogs.map((current) => current.waste_log_item_id))
          + index + 1,
        inventory_item_id: entry.inventory_item_id,
        staff_id: 1,
        item_name: item.item_name,
        quantity_wasted: entry.quantity,
        unit: item.unit,
        unit_cost: item.unit_cost ?? 0,
        waste_cost: entry.quantity * (item.unit_cost ?? 0),
        waste_reason: entry.reason.trim(),
        log_date: logDate,
        log_notes: null,
        source_transaction_id: entry.source_transaction_id,
        source_opening_stock: entry.source_opening_stock,
      }
    })
    mockWasteLogs.unshift(...results)
    notifyCatalogUpdated()
    return { waste_log_id: logId, entries: results }
  }

  const staffId = await getFirstStaffId()
  const { data, error } = await getSupabaseClient().rpc('log_waste_batches', {
    p_entries: entries.map((entry) => ({ ...entry, reason: entry.reason.trim() })),
    p_staff_id: staffId,
  })
  if (error) {
    throw new Error(`Could not log the waste batches: ${error.message}`)
  }
  if (!isPlainRecord(data) || typeof data.waste_log_id !== 'number' || !Array.isArray(data.entries)) {
    throw new Error('The waste batch update returned invalid data.')
  }
  notifyCatalogUpdated()
  return {
    waste_log_id: data.waste_log_id,
    entries: data.entries.map(parseWasteEntry),
  }
}

export async function undoWasteLogSubmission(wasteLogId: number): Promise<void> {
  if (!Number.isInteger(wasteLogId) || wasteLogId <= 0) {
    throw new Error('A valid waste_log_id is required to undo this submission.')
  }
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const entries = mockWasteLogs.filter((entry) => entry.waste_log_id === wasteLogId)
    if (entries.length === 0) throw new Error(`Waste submission ${wasteLogId} no longer exists.`)
    entries.forEach((entry) => {
      if (entry.source_opening_stock) {
        mockOpeningStockQuantities.set(
          entry.inventory_item_id,
          (mockOpeningStockQuantities.get(entry.inventory_item_id) ?? 0) + entry.quantity_wasted,
        )
      } else if (entry.source_transaction_id !== null && entry.source_transaction_id !== undefined) {
        mockRestockBatchRemaining.set(
          entry.source_transaction_id,
          (mockRestockBatchRemaining.get(entry.source_transaction_id) ?? 0) + entry.quantity_wasted,
        )
      }
      const item = mockInventoryItems.find(
        (candidate) => candidate.inventory_item_id === entry.inventory_item_id,
      )
      if (item) {
        const updatedQuantity = (mockInventoryQuantities.get(item.inventory_item_id)
          ?? item.quantity_available) + entry.quantity_wasted
        mockInventoryQuantities.set(item.inventory_item_id, updatedQuantity)
        item.quantity_available = updatedQuantity
      }
    })
    for (let index = mockWasteLogs.length - 1; index >= 0; index -= 1) {
      if (mockWasteLogs[index].waste_log_id === wasteLogId) mockWasteLogs.splice(index, 1)
    }
    notifyCatalogUpdated()
    return
  }
  const { error } = await getSupabaseClient().rpc('undo_waste_log_submission', {
    p_waste_log_id: wasteLogId,
  })
  if (error) {
    throw new Error(`Could not undo the waste submission: ${error.message}`)
  }
  notifyCatalogUpdated()
}

export async function deleteWasteLogEntry(
  wasteLogItemId: number,
): Promise<DeletedWasteEntry> {
  if (!Number.isInteger(wasteLogItemId) || wasteLogItemId <= 0) {
    throw new Error('A valid waste_log_item_id is required.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const index = mockWasteLogs.findIndex((entry) => entry.waste_log_item_id === wasteLogItemId)
    if (index < 0) {
      throw new Error(`Waste entry ${wasteLogItemId} does not exist in the demo data.`)
    }
    const [entry] = mockWasteLogs.splice(index, 1)
    if (entry.source_opening_stock) {
      mockOpeningStockQuantities.set(
        entry.inventory_item_id,
        (mockOpeningStockQuantities.get(entry.inventory_item_id) ?? 0) + entry.quantity_wasted,
      )
    } else if (entry.source_transaction_id !== null && entry.source_transaction_id !== undefined) {
      mockRestockBatchRemaining.set(
        entry.source_transaction_id,
        (mockRestockBatchRemaining.get(entry.source_transaction_id) ?? 0) + entry.quantity_wasted,
      )
    }
    const item = mockInventoryItems.find(
      (candidate) => candidate.inventory_item_id === entry.inventory_item_id,
    )
    if (item) {
      const updatedQuantity = (mockInventoryQuantities.get(item.inventory_item_id)
        ?? item.quantity_available) + entry.quantity_wasted
      mockInventoryQuantities.set(item.inventory_item_id, updatedQuantity)
      item.quantity_available = updatedQuantity
    }
    notifyCatalogUpdated()
    return { entry: { ...entry } }
  }

  const { data, error } = await getSupabaseClient().rpc('delete_waste_log_entry', {
    p_waste_log_item_id: wasteLogItemId,
  })
  if (error) {
    throw new Error(`Could not delete the waste entry: ${error.message}`)
  }
  const deleted = parseWasteEntry(data)
  notifyCatalogUpdated()
  return { entry: deleted }
}

export async function restoreWasteLogEntry(
  entry: WasteLogEntry,
): Promise<WasteLogEntry> {
  if (
    !Number.isInteger(entry.inventory_item_id)
    || entry.inventory_item_id <= 0
    || !Number.isInteger(entry.staff_id)
    || entry.staff_id <= 0
    || !Number.isFinite(entry.quantity_wasted)
    || entry.quantity_wasted <= 0
    || !Number.isFinite(new Date(entry.log_date).getTime())
    || !entry.waste_reason.trim()
  ) {
    throw new Error('The waste entry cannot be restored because its saved details are invalid.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const inventoryItem = mockInventoryItems.find(
      (item) => item.inventory_item_id === entry.inventory_item_id,
    )
    if (!inventoryItem) {
      throw new Error(`Inventory item ${entry.inventory_item_id} does not exist in the demo data.`)
    }
    const currentQuantity = mockInventoryQuantities.get(entry.inventory_item_id)
      ?? inventoryItem.quantity_available
    if (currentQuantity < entry.quantity_wasted) {
      throw new Error('Available inventory no longer covers this waste entry.')
    }
    if (entry.source_opening_stock) {
      const remaining = mockOpeningStockQuantities.get(entry.inventory_item_id) ?? 0
      if (remaining < entry.quantity_wasted) {
        throw new Error(`The selected opening stock no longer has enough quantity to restore this waste entry.`)
      }
      mockOpeningStockQuantities.set(entry.inventory_item_id, remaining - entry.quantity_wasted)
    } else if (entry.source_transaction_id !== null && entry.source_transaction_id !== undefined) {
      const remaining = mockRestockBatchRemaining.get(entry.source_transaction_id) ?? 0
      if (remaining < entry.quantity_wasted) {
        throw new Error(`The selected stock batch no longer has enough quantity to restore this waste entry.`)
      }
      mockRestockBatchRemaining.set(entry.source_transaction_id, remaining - entry.quantity_wasted)
    }
    const updatedQuantity = currentQuantity - entry.quantity_wasted
    mockInventoryQuantities.set(entry.inventory_item_id, updatedQuantity)
    inventoryItem.quantity_available = updatedQuantity
    const restoredEntry = {
      ...entry,
      waste_log_id: Math.max(0, ...mockWasteLogs.map((item) => item.waste_log_id)) + 1,
      waste_log_item_id: Math.max(0, ...mockWasteLogs.map((item) => item.waste_log_item_id)) + 1,
    }
    mockWasteLogs.unshift(restoredEntry)
    notifyCatalogUpdated()
    return { ...restoredEntry }
  }

  const { data, error } = await getSupabaseClient().rpc('restore_waste_log_entry', {
    p_inventory_item_id: entry.inventory_item_id,
    p_staff_id: entry.staff_id,
    p_log_date: entry.log_date,
    p_log_notes: entry.log_notes,
    p_quantity_wasted: entry.quantity_wasted,
    p_waste_reason: entry.waste_reason,
    p_source_transaction_id: entry.source_transaction_id ?? null,
    p_source_opening_stock: entry.source_opening_stock ?? false,
  })
  if (error) {
    throw new Error(`Could not restore the waste entry: ${error.message}`)
  }
  const restored = parseWasteEntry(data)
  notifyCatalogUpdated()
  return restored
}

function getReportPeriodBounds(period: ReportPeriod, now: Date): {
  start: Date
  end: Date
} {
  const manilaNow = getManilaShiftedDate(now)
  const year = manilaNow.getUTCFullYear()
  const month = manilaNow.getUTCMonth()
  const day = manilaNow.getUTCDate()

  if (period === 'today') {
    const startMs = Date.UTC(year, month, day) - MANILA_OFFSET_MS
    return { start: new Date(startMs), end: new Date(startMs + 86_400_000) }
  }
  if (period === 'week') {
    const daysSinceMonday = (manilaNow.getUTCDay() + 6) % 7
    const startMs = Date.UTC(year, month, day - daysSinceMonday) - MANILA_OFFSET_MS
    return { start: new Date(startMs), end: new Date(startMs + 7 * 86_400_000) }
  }

  const startMs = Date.UTC(year, month, 1) - MANILA_OFFSET_MS
  const endMs = Date.UTC(year, month + 1, 1) - MANILA_OFFSET_MS
  return { start: new Date(startMs), end: new Date(endMs) }
}

function getReportChartRange(period: ReportPeriod, start: Date, end: Date): string {
  const dateFormatter = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: MANILA_TIME_ZONE,
  })
  if (period === 'today') {
    return new Intl.DateTimeFormat('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      timeZone: MANILA_TIME_ZONE,
    }).format(start)
  }
  const lastDay = new Date(end.getTime() - 1)
  const startMonth = getManilaShiftedDate(start).getUTCMonth()
  const lastDayShifted = getManilaShiftedDate(lastDay)
  if (startMonth === lastDayShifted.getUTCMonth()) {
    return `${dateFormatter.format(start)}–${lastDayShifted.getUTCDate()}`
  }
  return `${dateFormatter.format(start)}–${dateFormatter.format(lastDay)}`
}

function getFulfilledTimestamp(record: OrderRecord): Date {
  return parseSupabaseTimestampAsUtc(record.order.delivered_at ?? record.order.order_date)
}

function makeReportChart(
  fulfilledOrders: OrderRecord[],
  period: ReportPeriod,
  start: Date,
): ReportChartPoint[] {
  const manilaStart = getManilaShiftedDate(start)
  const daysInMonth = new Date(
    Date.UTC(manilaStart.getUTCFullYear(), manilaStart.getUTCMonth() + 1, 0),
  ).getUTCDate()

  const points = period === 'today'
    ? ['9 AM', '11 AM', '1 PM', '3 PM', '5 PM', '7 PM', '9 PM'].map((label) => ({
        label,
        value: 0,
      }))
    : period === 'week'
      ? Array.from({ length: 7 }, (_, index) => {
          const date = new Date(start.getTime() + index * 86_400_000)
          return {
            label: new Intl.DateTimeFormat('en-US', {
              weekday: 'short',
              timeZone: MANILA_TIME_ZONE,
            }).format(date),
            value: 0,
          }
        })
      : Array.from({ length: Math.ceil(daysInMonth / 7) }, (_, index) => ({
          label: `Week ${index + 1}`,
          value: 0,
        }))

  for (const record of fulfilledOrders) {
    const fulfilledDate = getFulfilledTimestamp(record)
    const manilaDate = getManilaShiftedDate(fulfilledDate)
    if (period === 'today') {
      const hourBucket = Math.min(
        points.length - 1,
        Math.max(0, Math.floor((manilaDate.getUTCHours() - 9) / 2)),
      )
      points[hourBucket].value += record.order.total_amount
    } else if (period === 'week') {
      const dayIndex = Math.floor((fulfilledDate.getTime() - start.getTime()) / 86_400_000)
      if (dayIndex >= 0 && dayIndex < points.length) {
        points[dayIndex].value += record.order.total_amount
      }
    } else {
      const weekIndex = Math.floor((manilaDate.getUTCDate() - 1) / 7)
      if (weekIndex >= 0 && weekIndex < points.length) {
        points[weekIndex].value += record.order.total_amount
      }
    }
  }
  return points
}

function createSalesReport(
  orders: OrderRecord[],
  period: ReportPeriod,
  now: Date,
  wasteDeduction: number,
): SalesReport {
  const { start, end } = getReportPeriodBounds(period, now)
  const fulfilledOrders = orders.filter((record) => {
    if (!['Delivered', 'Fulfilled'].includes(record.order.order_status)) return false
    const completedDate = getFulfilledTimestamp(record)
    return completedDate >= start && completedDate < end
  })
  const fulfilledRevenue = fulfilledOrders.reduce(
    (total, record) => total + record.order.total_amount,
    0,
  )
  const breakdown = aggregateSalesBreakdown(fulfilledOrders, 3)

  const expiredCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const expiredOrders = orders.filter((record) => {
    const deadline = parseSupabaseTimestampAsUtc(record.order.payment_deadline)
    return (
      (record.order.order_status === 'Expired'
        || (record.order.order_status === 'Pending Payment'
          && deadline < now
          && deadline >= expiredCutoff))
    )
  }).length

  return {
    fulfilled_revenue: fulfilledRevenue,
    waste_deduction: wasteDeduction,
    net_revenue: fulfilledRevenue - wasteDeduction,
    fulfilled_orders: fulfilledOrders.length,
    average_order_value: fulfilledOrders.length
      ? Math.floor(fulfilledRevenue / fulfilledOrders.length)
      : 0,
    expired_orders: expiredOrders,
    chart_range: getReportChartRange(period, start, end),
    chart: makeReportChart(fulfilledOrders, period, start),
    top_products: breakdown.top_products,
    add_ons: breakdown.add_ons,
    add_on_revenue: breakdown.add_on_revenue,
  }
}

function createWasteReport(entries: WasteLogEntry[]): WasteReport {
  const itemTotals = new Map<string, WasteReportItem>()
  for (const entry of entries) {
    const current = itemTotals.get(entry.item_name) ?? {
      item_name: entry.item_name,
      quantity_wasted: 0,
      waste_cost: 0,
      unit: entry.unit,
      entries: 0,
    }
    current.quantity_wasted += entry.quantity_wasted
    current.waste_cost += entry.waste_cost
    current.entries += 1
    itemTotals.set(entry.item_name, current)
  }

  return {
    entry_count: entries.length,
    affected_items: itemTotals.size,
    total_waste_cost: entries.reduce((total, entry) => total + entry.waste_cost, 0),
    items: [...itemTotals.values()]
      .sort((first, second) => second.quantity_wasted - first.quantity_wasted),
    entries,
  }
}

const demoSalesReports: Record<ReportPeriod, SalesReport> = {
  today: {
    fulfilled_revenue: 6450,
    waste_deduction: 0,
    net_revenue: 6450,
    fulfilled_orders: 4,
    average_order_value: 1612,
    expired_orders: 2,
    chart_range: 'Today',
    chart: [
      { label: '9 AM', value: 650 },
      { label: '11 AM', value: 850 },
      { label: '1 PM', value: 1200 },
      { label: '3 PM', value: 1750 },
      { label: '5 PM', value: 2000 },
      { label: '7 PM', value: 0 },
      { label: '9 PM', value: 0 },
    ],
    top_products: [
      { product_name: 'Sunflower Bouquet', quantity_sold: 3, revenue: 2850 },
      { product_name: 'Pink Tulip Wrap', quantity_sold: 2, revenue: 2400 },
      { product_name: 'Classic Red Roses', quantity_sold: 1, revenue: 950 },
    ],
    add_ons: [
      { add_on_name: 'Greeting Card', quantity_sold: 3, revenue: 150 },
      { add_on_name: 'Satin Ribbon', quantity_sold: 4, revenue: 100 },
    ],
    add_on_revenue: 250,
  },
  week: {
    fulfilled_revenue: 42800,
    waste_deduction: 0,
    net_revenue: 42800,
    fulfilled_orders: 28,
    average_order_value: 1528,
    expired_orders: 2,
    chart_range: '',
    chart: [
      { label: 'Mon', value: 4200 },
      { label: 'Tue', value: 6100 },
      { label: 'Wed', value: 5000 },
      { label: 'Thu', value: 7400 },
      { label: 'Fri', value: 6300 },
      { label: 'Sat', value: 8200 },
      { label: 'Sun', value: 5600 },
    ],
    top_products: [
      { product_name: 'Tangled-Inspired Bouquet', quantity_sold: 9, revenue: 16650 },
      { product_name: 'Pink Tulip Wrap', quantity_sold: 12, revenue: 14400 },
      { product_name: 'Sunflower Bouquet', quantity_sold: 7, revenue: 6650 },
    ],
    add_ons: [
      { add_on_name: 'Greeting Card', quantity_sold: 18, revenue: 900 },
      { add_on_name: 'Satin Ribbon', quantity_sold: 16, revenue: 400 },
    ],
    add_on_revenue: 1300,
  },
  month: {
    fulfilled_revenue: 128400,
    waste_deduction: 0,
    net_revenue: 128400,
    fulfilled_orders: 84,
    average_order_value: 1528,
    expired_orders: 6,
    chart_range: 'This Month',
    chart: [
      { label: 'Week 1', value: 18200 },
      { label: 'Week 2', value: 24500 },
      { label: 'Week 3', value: 27100 },
      { label: 'Week 4', value: 24600 },
      { label: 'Week 5', value: 24000 },
    ],
    top_products: [
      { product_name: 'Tangled-Inspired Bouquet', quantity_sold: 27, revenue: 49950 },
      { product_name: 'Pink Tulip Wrap', quantity_sold: 36, revenue: 43200 },
      { product_name: 'Sunflower Bouquet', quantity_sold: 21, revenue: 19950 },
    ],
    add_ons: [
      { add_on_name: 'Greeting Card', quantity_sold: 52, revenue: 2600 },
      { add_on_name: 'Satin Ribbon', quantity_sold: 44, revenue: 1100 },
    ],
    add_on_revenue: 3700,
  },
}

export async function getReportsData(period: ReportPeriod): Promise<ReportsData> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const now = new Date()
    const { start, end } = getReportPeriodBounds(period, now)
    const demoWasteEntries = await getWasteLogEntries()
    const waste = createWasteReport(demoWasteEntries.filter((entry) => {
      const date = parseSupabaseTimestampAsUtc(entry.log_date)
      return date >= start && date < end
    }))
    const demoSales = demoSalesReports[period]
    const liveDemoReport = createSalesReport(mockOrders, period, now, waste.total_waste_cost)

    if (liveDemoReport.fulfilled_orders === 0) {
      return {
        sales: {
          ...demoSales,
          waste_deduction: waste.total_waste_cost,
          net_revenue: demoSales.fulfilled_revenue - waste.total_waste_cost,
          chart_range: getReportChartRange(period, start, end),
        },
        waste,
      }
    }

    const mergedProducts = new Map<string, TopSellingProduct>()
    for (const item of demoSales.top_products) {
      mergedProducts.set(item.product_name, { ...item })
    }
    for (const item of liveDemoReport.top_products) {
      const current = mergedProducts.get(item.product_name) ?? {
        product_name: item.product_name,
        quantity_sold: 0,
        revenue: 0,
      }
      current.quantity_sold += item.quantity_sold
      current.revenue = Math.round((current.revenue + item.revenue) * 100) / 100
      mergedProducts.set(item.product_name, current)
    }

    const mergedAddOns = new Map<string, TopSellingAddOn>()
    for (const item of demoSales.add_ons) {
      mergedAddOns.set(item.add_on_name.toLowerCase(), { ...item })
    }
    for (const item of liveDemoReport.add_ons) {
      const key = item.add_on_name.toLowerCase()
      const current = mergedAddOns.get(key) ?? {
        add_on_name: item.add_on_name,
        quantity_sold: 0,
        revenue: 0,
      }
      current.quantity_sold += item.quantity_sold
      current.revenue = Math.round((current.revenue + item.revenue) * 100) / 100
      mergedAddOns.set(key, current)
    }

    const combinedRevenue = demoSales.fulfilled_revenue + liveDemoReport.fulfilled_revenue
    const combinedOrders = demoSales.fulfilled_orders + liveDemoReport.fulfilled_orders
    const combinedAddOns = [...mergedAddOns.values()].sort(
      (first, second) => second.revenue - first.revenue || second.quantity_sold - first.quantity_sold,
    )
    const combinedAddOnRevenue = Math.round(
      combinedAddOns.reduce((sum, item) => sum + item.revenue, 0) * 100,
    ) / 100

    return {
      sales: {
        ...demoSales,
        fulfilled_revenue: combinedRevenue,
        waste_deduction: waste.total_waste_cost,
        net_revenue: combinedRevenue - waste.total_waste_cost,
        fulfilled_orders: combinedOrders,
        average_order_value: combinedOrders ? Math.floor(combinedRevenue / combinedOrders) : 0,
        expired_orders: Math.max(demoSales.expired_orders, liveDemoReport.expired_orders),
        chart_range: getReportChartRange(period, start, end),
        chart: demoSales.chart.map((point, index) => ({
          label: point.label,
          value: point.value + (liveDemoReport.chart[index]?.value ?? 0),
        })),
        top_products: [...mergedProducts.values()]
          .sort((first, second) => second.revenue - first.revenue)
          .slice(0, 3),
        add_ons: combinedAddOns,
        add_on_revenue: combinedAddOnRevenue,
      },
      waste,
    }
  }

  const now = new Date()
  const [orders, wasteEntries] = await Promise.all([
    getOrders(),
    getWasteLogEntries(),
  ])
  const { start, end } = getReportPeriodBounds(period, now)
  const periodWasteEntries = wasteEntries.filter((entry) => {
    const date = parseSupabaseTimestampAsUtc(entry.log_date)
    return date >= start && date < end
  })
  const waste = createWasteReport(periodWasteEntries)
  return {
    sales: createSalesReport(orders, period, now, waste.total_waste_cost),
    waste,
  }
}

async function getFirstStaffId(): Promise<number> {
  const supabase = getSupabaseClient()
  const { data: authData } = await supabase.auth.getUser()
  const userEmail = authData.user?.email?.trim()

  if (userEmail) {
    const { data: matchedStaff } = await supabase
      .from('staff')
      .select('staff_id')
      .ilike('email', userEmail)
      .limit(1)
      .maybeSingle()

    if (matchedStaff?.staff_id) {
      return matchedStaff.staff_id
    }
  }

  const { data, error } = await supabase
    .from('staff')
    .select('staff_id')
    .order('staff_id', { ascending: true })
    .limit(1)
    .maybeSingle()

  if (error) {
    throw new Error(`Could not find a staff member for this action: ${error.message}`)
  }
  if (!data) {
    throw new Error('Add a staff record before performing staff actions.')
  }
  return data.staff_id
}

export async function restockInventoryItem(
  inventoryItemId: number,
  quantity: number,
  staffId?: number,
): Promise<InventoryListItem> {
  if (!Number.isInteger(inventoryItemId) || inventoryItemId <= 0) {
    throw new Error('A valid inventory_item_id is required.')
  }
  if (!Number.isFinite(quantity) || quantity <= 0 || Math.round(quantity * 100) !== quantity * 100) {
    throw new Error('Restock quantity must be greater than zero with at most two decimal places.')
  }
  if (staffId !== undefined && (!Number.isInteger(staffId) || staffId <= 0)) {
    throw new Error('A valid staff_id is required.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const item = mockInventoryItems.find(
      (inventoryItem) => inventoryItem.inventory_item_id === inventoryItemId,
    )
    if (!item) {
      throw new Error(`Inventory item ${inventoryItemId} does not exist in the demo data.`)
    }

    const currentQuantity = mockInventoryQuantities.get(inventoryItemId)
      ?? item.quantity_available
    const nextQuantity = currentQuantity + quantity
    mockInventoryQuantities.set(inventoryItemId, nextQuantity)
    item.quantity_available = nextQuantity
    const transactionId = Math.max(0, ...mockInventoryTransactions.map((row) => row.transaction_id)) + 1
    mockInventoryTransactions.unshift({
      transaction_id: transactionId,
      inventory_item_id: inventoryItemId,
      staff_id: staffId ?? 1,
      order_id: null,
      transaction_type: 'Restock',
      quantity_changed: quantity,
      transaction_date: new Date().toISOString(),
    })
    mockRestockBatchRemaining.set(transactionId, quantity)
    notifyCatalogUpdated()

    return { ...item }
  }

  const restockingStaffId = staffId ?? await getFirstStaffId()
  if (!Number.isInteger(restockingStaffId) || restockingStaffId <= 0) {
    throw new Error('A valid staff_id is required.')
  }

  const { data, error } = await getSupabaseClient().rpc('restock_inventory_item', {
    p_inventory_item_id: inventoryItemId,
    p_quantity: quantity,
    p_staff_id: restockingStaffId,
  })

  if (error) {
    throw new Error(`Could not restock inventory: ${error.message}`)
  }
  if (!data) {
    throw new Error('The inventory restock completed without returning the updated item.')
  }

  notifyCatalogUpdated()
  return { ...(data as InventoryItem), expires_in_days: null }
}

export async function createPendingOrder(
  customerId: number,
  items: OrderItemInput[],
): Promise<PendingOrderResult> {
  assertOrderItems(items)
  if (!Number.isInteger(customerId) || customerId <= 0) {
    throw new Error('A valid customer_id is required.')
  }

  if (!isSupabaseConfigured) {
    const customerNames: Record<number, { name: string; phone: string }> = {
      1: { name: 'Luigi Benedict Verador', phone: '0917 555 0143' },
      2: { name: 'Neo Eric Juarez', phone: '0920 143 5566' },
      3: { name: 'Leo Francis Jumawan', phone: '0918 442 3810' },
      4: { name: 'Lee Angelo Amatiaga', phone: '0995 764 9921' },
      5: { name: 'Mikaela Santos', phone: '0916 701 4432' },
    }
    const customer = customerNames[customerId]
    if (!customer) {
      throw new Error(`Customer ${customerId} does not exist in the demo data.`)
    }

    const orderId = Math.max(...mockOrders.map((record) => record.order.order_id)) + 1
    const displayItems = items.map((item, index) => {
      const product = mockProducts.find((candidate) => candidate.product_id === item.product_id)
      if (!product) {
        throw new Error(`Product ${item.product_id} does not exist in the demo data.`)
      }
      if (!product.active) {
        throw new Error(`Product "${product.product_name}" is inactive.`)
      }
      return displayItem(
        1000 + orderId * 10 + index,
        product.product_id,
        product.product_name,
        item.quantity,
        product.selling_price,
        item.customization_notes ?? '',
      )
    })
    const stock = checkMockStock(items)
    const record = makeMockOrder(
      orderId,
      customerId,
      customer.name,
      customer.phone,
      stock.available ? 'Pending Payment' : 'Rejected',
      displayItems,
      'Delivery',
      16,
      { stockAvailable: stock.available },
    )
    record.stock = stock
    mockOrders.unshift(record)
    notifyCatalogUpdated()
    return { order: { ...record.order }, stock }
  }

  const supabase = getSupabaseClient()
  const productIds = [...new Set(items.map((item) => item.product_id))]
  const { data: products, error: productsError } = await supabase
    .from('product')
    .select('product_id, product_name, selling_price, active')
    .in('product_id', productIds)

  if (productsError) {
    throw new Error(`Could not load products: ${productsError.message}`)
  }

  const productById = new Map(
    ((products ?? []) as Pick<Product, 'product_id' | 'product_name' | 'selling_price' | 'active'>[])
      .map((product) => [product.product_id, product]),
  )

  for (const productId of productIds) {
    const product = productById.get(productId)
    if (!product) {
      throw new Error(`Product ${productId} does not exist.`)
    }
    if (!product.active) {
      throw new Error(`Product "${product.product_name}" is inactive.`)
    }
  }

  const now = new Date()
  const paymentDeadline = new Date(now.getTime() + PAYMENT_WINDOW_MS)
  const totalAmountInCents = items.reduce((total, item) => {
    const product = productById.get(item.product_id)
    if (!product) {
      throw new Error(`Product ${item.product_id} does not exist.`)
    }
    return total + Math.round(product.selling_price * 100) * item.quantity
  }, 0)
  const totalAmount = totalAmountInCents / 100

  const { data: order, error: orderError } = await supabase
    .from('customer_order')
    .insert({
      customer_id: customerId,
      order_date: now.toISOString(),
      order_status: 'Pending Payment',
      total_amount: totalAmount,
      payment_deadline: paymentDeadline.toISOString(),
    })
    .select('*')
    .single()

  if (orderError) {
    throw new Error(`Could not create order: ${orderError.message}`)
  }

  const orderItems = items.map((item) => {
    const product = productById.get(item.product_id)
    if (!product) {
      throw new Error(`Product ${item.product_id} does not exist.`)
    }
    return {
      order_id: order.order_id,
      product_id: item.product_id,
      quantity: item.quantity,
      unit_price: product.selling_price,
      sub_total: (Math.round(product.selling_price * 100) * item.quantity) / 100,
      customization_notes: item.customization_notes ?? null,
    }
  })

  const { error: orderItemsError } = await supabase.from('order_item').insert(orderItems)
  if (orderItemsError) {
    const { error: cleanupError } = await supabase
      .from('customer_order')
      .delete()
      .eq('order_id', order.order_id)

    const cleanupMessage = cleanupError
      ? ` The incomplete order could not be removed: ${cleanupError.message}`
      : ''
    throw new Error(`Could not add order items: ${orderItemsError.message}.${cleanupMessage}`)
  }

  const stock = await checkStockAvailability(items)
  if (!stock.available) {
    const { data: rejectedOrder, error: rejectError } = await supabase
      .from('customer_order')
      .update({ order_status: 'Rejected' })
      .eq('order_id', order.order_id)
      .eq('order_status', 'Pending Payment')
      .select('*')
      .single()

    if (rejectError) {
      throw new Error(`Stock is unavailable and the order could not be rejected: ${rejectError.message}`)
    }

    return { order: rejectedOrder as CustomerOrder, stock }
  }

  return { order: order as CustomerOrder, stock }
}

async function cleanupNewOrder(
  supabase: SupabaseClient,
  orderId: number,
): Promise<string> {
  const cleanupErrors: string[] = []

  for (const table of ['payment', 'fulfillment', 'order_item'] as const) {
    const { error } = await supabase.from(table).delete().eq('order_id', orderId)
    if (error) cleanupErrors.push(`${table}: ${error.message}`)
  }

  const { error } = await supabase
    .from('customer_order')
    .delete()
    .eq('order_id', orderId)
  if (error) cleanupErrors.push(`customer_order: ${error.message}`)

  return cleanupErrors.length
    ? ` Cleanup issue(s): ${cleanupErrors.join('; ')}.`
    : ''
}

function buildStructuredOrderNotes(input: {
  addOns: string[]
  giftMessage: string
  customizationNotes: string
  messengerAccount: string
  recipientName: string
  recipientPhone: string
}): string {
  const lines: string[] = []
  const safeCustomNotes = sanitizeSingleLineInput(input.customizationNotes)
  const safeMessenger = sanitizeSingleLineInput(input.messengerAccount)
  const safeRecipientName = sanitizeSingleLineInput(input.recipientName)
  const safeRecipientPhone = sanitizeSingleLineInput(input.recipientPhone)
  const safeGiftMessage = sanitizeCardMessage(input.giftMessage)

  if (safeCustomNotes) lines.push(safeCustomNotes)
  for (const addOn of input.addOns) {
    const cleanAddOn = sanitizeSingleLineInput(addOn)
    if (cleanAddOn) lines.push(`Add-on: ${cleanAddOn}`)
  }
  if (safeMessenger) lines.push(`Messenger: ${safeMessenger}`)
  if (safeRecipientName && safeRecipientPhone) {
    lines.push(`Recipient: ${safeRecipientName} · ${safeRecipientPhone}`)
  }
  if (safeGiftMessage) lines.push(`Card message: ${safeGiftMessage}`)
  return lines.join('\n')
}

export async function createOrder(input: NewOrderInput): Promise<PendingOrderResult> {
  const nameParts = input.customer_name.trim().split(/\s+/).filter(Boolean)
  if (nameParts.length < 2) {
    throw new Error('Enter the customer’s first and last name.')
  }
  const customerPhone = input.customer_phone.trim()
  if (!customerPhone) {
    throw new Error('A customer phone number is required.')
  }
  const messengerAccount = input.messenger_account?.trim() ?? ''
  if (messengerAccount.length > 255) {
    throw new Error('The Facebook or Messenger link must be 255 characters or fewer.')
  }
  const recipientName = input.recipient_name?.trim() ?? ''
  const recipientPhone = input.recipient_phone?.trim() ?? ''
  if (Boolean(recipientName) !== Boolean(recipientPhone)) {
    throw new Error('Enter both the recipient name and contact number.')
  }
  assertOrderItems(input.items)
  if (input.fulfillment_type !== 'Delivery' && input.fulfillment_type !== 'Pick-up') {
    throw new Error('Choose Delivery or Pick-up for fulfillment.')
  }

  const deliveryAddress = input.delivery_address?.trim() ?? ''
  if (input.fulfillment_type === 'Delivery' && !deliveryAddress) {
    throw new Error('Enter a delivery address for delivery orders.')
  }

  const fulfillmentDate = new Date(input.fulfillment_date)
  if (!Number.isFinite(fulfillmentDate.getTime()) || fulfillmentDate.getTime() <= Date.now()) {
    throw new Error('Choose a future delivery or pickup date and time.')
  }
  if (
    input.payment_status !== 'Pending Verification'
    && input.payment_status !== 'Paid'
  ) {
    throw new Error('Choose a valid payment status.')
  }
  const paymentMethod = input.payment_method?.trim() ?? ''
  if (!paymentMethod) {
    throw new Error('Choose a payment method.')
  }

  const firstName = nameParts[0]
  const lastName = nameParts.slice(1).join(' ')
  const addOnCharges = (input.add_ons ?? [])
    .map((entry) => parseAddOnCharge(entry))
    .filter((entry) => entry.label.length > 0)
  const addOnNoteLabels = addOnCharges.map((entry) =>
    formatAddOnNoteLabel(entry.label, entry.amount),
  )
  const notes = buildStructuredOrderNotes({
    addOns: addOnNoteLabels,
    giftMessage: input.gift_message?.trim() ?? '',
    customizationNotes: input.customization_notes?.trim() ?? '',
    messengerAccount,
    recipientName,
    recipientPhone,
  })
  if (notes.length > 4000) {
    throw new Error('Order notes must be 4,000 characters or fewer.')
  }

  const mergedQuantities = new Map<number, number>()
  for (const item of input.items) {
    mergedQuantities.set(
      item.product_id,
      (mergedQuantities.get(item.product_id) ?? 0) + item.quantity,
    )
  }
  const normalizedItems: OrderItemInput[] = [...mergedQuantities.entries()].map(
    ([product_id, quantity], index) => ({
      product_id,
      quantity,
      customization_notes: index === 0 ? (notes || null) : null,
    }),
  )
  const uniqueProductIds = normalizedItems.map((item) => item.product_id)
  let selectedProducts: Pick<Product, 'product_id' | 'product_name' | 'selling_price' | 'active'>[]
  let stock: StockAvailability

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    selectedProducts = uniqueProductIds.map((productId) => {
      const demoProduct = mockProducts.find((candidate) => candidate.product_id === productId)
      if (!demoProduct) {
        throw new Error(`Product ${productId} does not exist in the demo data.`)
      }
      if (!demoProduct.active) {
        throw new Error(`Product "${demoProduct.product_name}" is inactive.`)
      }
      return demoProduct
    })
    stock = await checkStockAvailability(normalizedItems)

    const now = new Date()
    const productById = new Map(selectedProducts.map((product) => [product.product_id, product]))
    const pricing = calculateOrderPricing(
      normalizedItems.map((item) => {
        const product = productById.get(item.product_id)!
        return {
          product_id: product.product_id,
          product_name: product.product_name,
          selling_price: product.selling_price,
          quantity: item.quantity,
        }
      }),
      { addOns: addOnCharges, fulfillmentType: input.fulfillment_type },
    )
    const totalAmount = pricing.total
    const orderId = Math.max(0, ...mockOrders.map((record) => record.order.order_id)) + 1
    const customerId = Math.max(0, ...mockOrders.map((record) => record.order.customer_id)) + 1
    const displayOrderItems: OrderDisplayItem[] = normalizedItems.map((item, index) => {
      const product = productById.get(item.product_id)!
      const pricedItem = pricing.items[index]
      return {
        order_item_id: 1000 + orderId * 10 + index,
        product_id: product.product_id,
        product_name: product.product_name,
        quantity: item.quantity,
        unit_price: product.selling_price,
        sub_total: pricedItem?.amount ?? product.selling_price * item.quantity,
        details: index === 0 ? notes : '',
      }
    })
    const isPaid = input.payment_status === 'Paid' && stock.available
    const status: OrderWorkflowStatus = !stock.available
      ? 'Rejected'
      : isPaid
        ? 'Confirmed'
        : 'Pending Payment'
    if (isPaid) {
      deductMockStock(normalizedItems)
      notifyCatalogUpdated()
    }
    const record: OrderRecord = {
      order: {
        order_id: orderId,
        customer_id: customerId,
        order_date: now.toISOString(),
        order_status: status,
        total_amount: totalAmount,
        payment_deadline: new Date(now.getTime() + PAYMENT_WINDOW_MS).toISOString(),
        delivered_at: null,
      },
      order_number: `#${String(orderId).padStart(4, '0')}`,
      customer_name: `${firstName} ${lastName}`,
      customer_phone: customerPhone,
      fulfillment: {
        fulfillment_id: orderId,
        order_id: orderId,
        handled_by_staff_id: 1,
        fulfillment_type: input.fulfillment_type,
        fulfillment_status: isPaid ? 'Confirmed' : 'Pending',
        delivery_address: input.fulfillment_type === 'Delivery' ? deliveryAddress : null,
        fulfillment_date: fulfillmentDate.toISOString(),
      },
      payment: stock.available
        ? {
            payment_id: Math.max(
              100,
              ...mockOrders.map((order) => order.payment?.payment_id ?? 0),
            ) + 1,
            order_id: orderId,
            verified_by_staff_id: isPaid ? 1 : null,
            amount: totalAmount,
            payment_method: paymentMethod,
            payment_status: isPaid ? 'Verified' : 'Pending Verification',
            paid_at: now.toISOString(),
          }
        : null,
      items: displayOrderItems,
      charges: pricing.charges,
      stock,
    }
    mockOrders.unshift(record)
    notifyCatalogUpdated()
    return { order: { ...record.order }, stock }
  }

  const supabase = getSupabaseClient()
  const { data: loadedProducts, error: productError } = await supabase
    .from('product')
    .select('product_id, product_name, selling_price, active')
    .in('product_id', uniqueProductIds)

  if (productError) {
    throw new Error(`Could not load the selected products: ${productError.message}`)
  }
  const productById = new Map(
    ((loadedProducts ?? []) as Pick<Product, 'product_id' | 'product_name' | 'selling_price' | 'active'>[])
      .map((product) => [product.product_id, product]),
  )
  selectedProducts = uniqueProductIds.map((productId) => {
    const product = productById.get(productId)
    if (!product) {
      throw new Error(`Product ${productId} does not exist.`)
    }
    if (!product.active) {
      throw new Error(`Product "${product.product_name}" is inactive.`)
    }
    return product
  })

  stock = await checkStockAvailability(normalizedItems)
  const staffId = await getFirstStaffId()
  const contactResult = await supabase
    .from('customer')
    .select('customer_id')
    .eq('contact_number', customerPhone)
    .maybeSingle()

  if (contactResult.error) {
    throw new Error(`Could not find the customer: ${contactResult.error.message}`)
  }

  let safeMessengerForCustomer: string | null = messengerAccount || null
  if (safeMessengerForCustomer) {
    let messengerCheck = supabase
      .from('customer')
      .select('customer_id')
      .eq('messenger_account', safeMessengerForCustomer)
    if (contactResult.data) {
      messengerCheck = messengerCheck.neq('customer_id', contactResult.data.customer_id)
    }
    const { data: conflictingCustomer } = await messengerCheck.maybeSingle()
    if (conflictingCustomer) {
      safeMessengerForCustomer = null
    }
  }

  let customerId: number
  if (contactResult.data) {
    const { data: updatedCustomer, error } = await supabase
      .from('customer')
      .update({
        first_name: firstName,
        last_name: lastName,
        ...(safeMessengerForCustomer ? { messenger_account: safeMessengerForCustomer } : {}),
      })
      .eq('customer_id', contactResult.data.customer_id)
      .select('customer_id')
      .single()

    if (error) {
      throw new Error(`Could not update the customer: ${error.message}`)
    }
    customerId = updatedCustomer.customer_id
  } else {
    const { data: newCustomer, error } = await supabase
      .from('customer')
      .insert({
        first_name: firstName,
        last_name: lastName,
        contact_number: customerPhone,
        messenger_account: safeMessengerForCustomer,
      })
      .select('customer_id')
      .single()

    if (error) {
      throw new Error(`Could not create the customer: ${error.message}`)
    }
    customerId = newCustomer.customer_id
  }

  const now = new Date()
  const pricing = calculateOrderPricing(
    normalizedItems.map((item) => {
      const product = productById.get(item.product_id)!
      return {
        product_id: product.product_id,
        product_name: product.product_name,
        selling_price: product.selling_price,
        quantity: item.quantity,
      }
    }),
    { addOns: addOnCharges, fulfillmentType: input.fulfillment_type },
  )
  const totalAmount = pricing.total
  const status: OrderWorkflowStatus = stock.available ? 'Pending Payment' : 'Rejected'
  const { data: order, error: orderError } = await supabase
    .from('customer_order')
    .insert({
      customer_id: customerId,
      order_date: now.toISOString(),
      order_status: status,
      total_amount: totalAmount,
      payment_deadline: new Date(now.getTime() + PAYMENT_WINDOW_MS).toISOString(),
    })
    .select('*')
    .single()

  if (orderError) {
    throw new Error(`Could not create order: ${orderError.message}`)
  }
  let createdOrder = order as CustomerOrder

  const orderItemRows = normalizedItems.map((item, index) => {
    const product = productById.get(item.product_id)!
    const pricedItem = pricing.items[index]
    return {
      order_id: order.order_id,
      product_id: product.product_id,
      quantity: item.quantity,
      unit_price: product.selling_price,
      sub_total: pricedItem?.amount ?? (Math.round(product.selling_price * 100) * item.quantity) / 100,
      customization_notes: index === 0 ? (notes || null) : null,
    }
  })

  const { error: itemError } = await supabase
    .from('order_item')
    .insert(orderItemRows)

  if (itemError) {
    const cleanupMessage = await cleanupNewOrder(supabase, order.order_id)
    throw new Error(`Could not add order items: ${itemError.message}.${cleanupMessage}`)
  }

  const { error: fulfillmentError } = await supabase
    .from('fulfillment')
    .insert({
      order_id: order.order_id,
      handled_by_staff_id: staffId,
      fulfillment_type: input.fulfillment_type,
      fulfillment_status: 'Pending',
      delivery_address: input.fulfillment_type === 'Delivery' ? deliveryAddress : null,
      fulfillment_date: fulfillmentDate.toISOString(),
    })

  if (fulfillmentError) {
    const cleanupMessage = await cleanupNewOrder(supabase, order.order_id)
    throw new Error(`Could not save fulfillment details: ${fulfillmentError.message}.${cleanupMessage}`)
  }

  if (stock.available) {
    const { data: payment, error: paymentError } = await supabase
      .from('payment')
      .insert({
        order_id: order.order_id,
        amount: totalAmount,
        payment_method: paymentMethod,
        payment_status: 'Pending Verification',
        paid_at: now.toISOString(),
      })
      .select('payment_id')
      .single()

    if (paymentError) {
      const cleanupMessage = await cleanupNewOrder(supabase, order.order_id)
      throw new Error(`Could not save payment details: ${paymentError.message}.${cleanupMessage}`)
    }

    if (input.payment_status === 'Paid') {
      const { error: confirmationError } = await supabase.rpc(
        'verify_payment_and_confirm_order',
        {
          p_order_id: order.order_id,
          p_payment_id: payment.payment_id,
          p_staff_id: staffId,
        },
      )

      if (confirmationError) {
        const cleanupMessage = await cleanupNewOrder(supabase, order.order_id)
        throw new Error(
          `Could not mark the payment as paid and confirm the order: ${confirmationError.message}.${cleanupMessage}`,
        )
      }
      createdOrder = { ...createdOrder, order_status: 'Confirmed' }
      notifyCatalogUpdated()
    }
  }

  return { order: createdOrder, stock }
}

export async function submitPayment(
  orderId: number,
  amount: number,
  paymentMethod: string,
): Promise<number> {
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('A valid order_id is required.')
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Payment amount must be greater than zero.')
  }
  if (!paymentMethod.trim()) {
    throw new Error('A payment method is required.')
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const record = mockOrders.find((candidate) => candidate.order.order_id === orderId)
    if (!record) {
      throw new Error(`Order ${orderId} does not exist in the demo data.`)
    }
    if (record.order.order_status !== 'Pending Payment') {
      throw new Error('This order is not awaiting payment.')
    }
    if (new Date(record.order.payment_deadline).getTime() <= Date.now()) {
      throw new Error('The payment deadline has passed.')
    }

    const paymentId = 100 + orderId
    record.payment = {
      payment_id: paymentId,
      order_id: orderId,
      verified_by_staff_id: null,
      amount,
      payment_method: paymentMethod.trim(),
      payment_status: 'Pending Verification',
      paid_at: new Date().toISOString(),
    }
    return paymentId
  }

  const supabase = getSupabaseClient()
  const { data: order, error: orderError } = await supabase
    .from('customer_order')
    .select('order_status, payment_deadline')
    .eq('order_id', orderId)
    .single()

  if (orderError) {
    throw new Error(`Could not load order: ${orderError.message}`)
  }
  if (order.order_status !== 'Pending Payment') {
    throw new Error('This order is not awaiting payment.')
  }
  if (new Date(order.payment_deadline).getTime() <= Date.now()) {
    throw new Error('The payment deadline has passed.')
  }

  const { data: payment, error: paymentError } = await supabase
    .from('payment')
    .insert({
      order_id: orderId,
      amount,
      payment_method: paymentMethod.trim(),
      payment_status: 'Pending Verification',
      paid_at: new Date().toISOString(),
    })
    .select('payment_id')
    .single()

  if (paymentError) {
    throw new Error(`Could not record payment: ${paymentError.message}`)
  }

  return payment.payment_id
}

export async function verifyPaymentAndConfirmOrder(
  orderId: number,
  paymentId: number,
  staffId?: number,
): Promise<CustomerOrder> {
  for (const [name, id] of [['order_id', orderId], ['payment_id', paymentId]] as const) {
    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`A valid ${name} is required.`)
    }
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const record = mockOrders.find((candidate) => candidate.order.order_id === orderId)
    if (!record) {
      throw new Error(`Order ${orderId} does not exist in the demo data.`)
    }
    if (record.order.order_status !== 'Pending Payment') {
      throw new Error('This order is not awaiting payment.')
    }
    if (!record.payment || record.payment.payment_id !== paymentId) {
      throw new Error('No matching payment is awaiting verification for this order.')
    }
    if (record.payment.payment_status.trim().toLowerCase() !== 'pending verification') {
      throw new Error('This payment is not awaiting verification.')
    }
    if (record.payment.amount !== record.order.total_amount) {
      throw new Error('Payment amount does not match the order total.')
    }
    if (new Date(record.order.payment_deadline).getTime() <= Date.now()) {
      throw new Error('The payment deadline has passed.')
    }

    const stock = checkMockStock(record.items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
    })))
    if (!stock.available) {
      record.stock = stock
      throw new Error('Insufficient stock to confirm this order.')
    }

    deductMockStock(record.items.map((item) => ({
      product_id: item.product_id,
      quantity: item.quantity,
    })))
    record.payment.payment_status = 'Verified'
    record.payment.verified_by_staff_id = staffId ?? 1
    record.order.order_status = 'Confirmed'
    record.fulfillment = record.fulfillment
      ? { ...record.fulfillment, fulfillment_status: 'Confirmed' }
      : null
    record.stock = stock
    notifyCatalogUpdated()
    return { ...record.order }
  }

  const supabase = getSupabaseClient()
  let verifierStaffId = staffId
  if (verifierStaffId === undefined) {
    verifierStaffId = await getFirstStaffId()
  }
  if (
    verifierStaffId === undefined
    || !Number.isInteger(verifierStaffId)
    || verifierStaffId <= 0
  ) {
    throw new Error('A valid staff_id is required.')
  }

  const { error: confirmationError } = await supabase.rpc(
    'verify_payment_and_confirm_order',
    {
      p_order_id: orderId,
      p_payment_id: paymentId,
      p_staff_id: verifierStaffId,
    },
  )

  if (confirmationError) {
    throw new Error(`Could not verify payment and confirm order: ${confirmationError.message}`)
  }

  const { data: order, error: orderError } = await supabase
    .from('customer_order')
    .select('*')
    .eq('order_id', orderId)
    .single()

  if (orderError) {
    throw new Error(`Order was confirmed, but could not be reloaded: ${orderError.message}`)
  }

  notifyCatalogUpdated()
  return order as CustomerOrder
}

export async function transitionOrderStatus(
  orderId: number,
  nextStatus: OrderWorkflowStatus,
  options: { rejectionReason?: string | null } = {},
): Promise<CustomerOrder> {
  const allowedNextStatuses: Record<string, OrderWorkflowStatus[]> = {
    'Pending Payment': ['Rejected'],
    Expired: ['Rejected'],
    Confirmed: ['Ready', 'Rejected'],
    Ready: ['Delivered', 'Rejected'],
    Delivered: [],
    Rejected: [],
  }

  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('A valid order_id is required.')
  }
  const cleanReason = sanitizeSingleLineInput(options.rejectionReason ?? '').slice(0, 1000)
  const deliveredAt = nextStatus === 'Delivered' ? new Date().toISOString() : null

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    const record = mockOrders.find((candidate) => candidate.order.order_id === orderId)
    if (!record) {
      throw new Error(`Order ${orderId} does not exist in the demo data.`)
    }
    const currentStatus = record.order.order_status
    if (!allowedNextStatuses[currentStatus]?.includes(nextStatus)) {
      throw new Error(`Order cannot transition from "${currentStatus}" to "${nextStatus}".`)
    }
    record.order.order_status = nextStatus
    if (deliveredAt) record.order.delivered_at = deliveredAt
    if (nextStatus === 'Rejected') {
      record.order.rejection_reason = cleanReason || null
    }
    if (record.fulfillment) {
      const fulfillmentStatus: Record<OrderWorkflowStatus, string> = {
        'Pending Payment': 'Pending',
        Confirmed: 'Confirmed',
        Ready: 'Ready',
        Delivered: 'Delivered',
        Rejected: 'Rejected',
      }
      record.fulfillment.fulfillment_status = fulfillmentStatus[nextStatus]
    }
    notifyCatalogUpdated()
    return { ...record.order }
  }

  const supabase = getSupabaseClient()
  const { data: currentOrder, error: currentOrderError } = await supabase
    .from('customer_order')
    .select('order_status')
    .eq('order_id', orderId)
    .single()

  if (currentOrderError) {
    throw new Error(`Could not load order: ${currentOrderError.message}`)
  }

  const currentStatus = currentOrder.order_status
  if (!allowedNextStatuses[currentStatus]?.includes(nextStatus)) {
    throw new Error(`Order cannot transition from "${currentStatus}" to "${nextStatus}".`)
  }

  const updatePayload: Record<string, unknown> = {
    order_status: nextStatus,
    ...(deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(nextStatus === 'Rejected' && cleanReason ? { rejection_reason: cleanReason } : {}),
  }

  let { data: updatedOrder, error: updateError } = await supabase
    .from('customer_order')
    .update(updatePayload)
    .eq('order_id', orderId)
    .eq('order_status', currentStatus)
    .select('*')
    .single()

  if (
    updateError
    && 'rejection_reason' in updatePayload
    && (updateError.code === '42703'
      || updateError.code === 'PGRST204'
      || updateError.message.toLowerCase().includes('rejection_reason'))
  ) {
    const fallbackResult = await supabase
      .from('customer_order')
      .update({ order_status: nextStatus })
      .eq('order_id', orderId)
      .eq('order_status', currentStatus)
      .select('*')
      .single()
    updatedOrder = fallbackResult.data
    updateError = fallbackResult.error
  }

  if (updateError) {
    throw new Error(`Could not transition order status: ${updateError.message}`)
  }

  notifyCatalogUpdated()
  return updatedOrder as CustomerOrder
}

function mapShopSettingsRow(row: Record<string, unknown> | null | undefined): ShopSettings {
  if (!row) return { ...SHOP_CONFIG }
  return {
    shopName: typeof row.shop_name === 'string' && row.shop_name.trim()
      ? row.shop_name.trim()
      : SHOP_CONFIG.shopName,
    shopLocation: typeof row.shop_location === 'string' && row.shop_location.trim()
      ? row.shop_location.trim()
      : SHOP_CONFIG.shopLocation,
    gcashNumber: typeof row.gcash_number === 'string' && row.gcash_number.trim()
      ? row.gcash_number.trim()
      : SHOP_CONFIG.gcashNumber,
    gcashAccountName: typeof row.gcash_account_name === 'string' && row.gcash_account_name.trim()
      ? row.gcash_account_name.trim()
      : SHOP_CONFIG.gcashAccountName,
    deliveryFee: typeof row.delivery_fee === 'number' && Number.isFinite(row.delivery_fee) && row.delivery_fee >= 0
      ? row.delivery_fee
      : Number.isFinite(Number(row.delivery_fee)) && Number(row.delivery_fee) >= 0
        ? Number(row.delivery_fee)
        : SHOP_CONFIG.deliveryFee,
    openHour: typeof row.open_hour === 'number' && Number.isInteger(row.open_hour)
      ? row.open_hour
      : SHOP_CONFIG.openHour,
    closeHour: typeof row.close_hour === 'number' && Number.isInteger(row.close_hour)
      ? row.close_hour
      : SHOP_CONFIG.closeHour,
    minLeadTimeMinutes: typeof row.min_lead_time_minutes === 'number' && Number.isInteger(row.min_lead_time_minutes)
      ? row.min_lead_time_minutes
      : SHOP_CONFIG.minLeadTimeMinutes,
  }
}

export async function getShopSettings(): Promise<ShopSettings> {
  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    return { ...mockShopSettings }
  }

  try {
    const { data, error } = await getSupabaseClient()
      .from('shop_settings')
      .select('shop_name, shop_location, gcash_number, gcash_account_name, delivery_fee, open_hour, close_hour, min_lead_time_minutes')
      .eq('id', 1)
      .maybeSingle()

    if (error || !data) {
      return { ...SHOP_CONFIG }
    }

    return mapShopSettingsRow(data as Record<string, unknown>)
  } catch {
    return { ...SHOP_CONFIG }
  }
}

export async function updateShopSettings(input: {
  shopName: string
  shopLocation: string
  gcashNumber: string
  gcashAccountName: string
  deliveryFee: number
}): Promise<ShopSettings> {
  const validation = validateShopSettingsInput(input)
  if (!validation.ok) {
    throw new Error(validation.error)
  }

  if (!isSupabaseConfigured) {
    hydrateDemoStateFromStorage()
    mockShopSettings.shopName = validation.value.shopName
    mockShopSettings.shopLocation = validation.value.shopLocation
    mockShopSettings.gcashNumber = validation.value.gcashNumber
    mockShopSettings.gcashAccountName = validation.value.gcashAccountName
    mockShopSettings.deliveryFee = validation.value.deliveryFee
    notifyCatalogUpdated()
    return { ...mockShopSettings }
  }

  const { data, error } = await getSupabaseClient()
    .from('shop_settings')
    .upsert(
      {
        id: 1,
        shop_name: validation.value.shopName,
        shop_location: validation.value.shopLocation,
        gcash_number: validation.value.gcashNumber,
        gcash_account_name: validation.value.gcashAccountName,
        delivery_fee: validation.value.deliveryFee,
      },
      { onConflict: 'id' },
    )
    .select('shop_name, shop_location, gcash_number, gcash_account_name, delivery_fee, open_hour, close_hour, min_lead_time_minutes')
    .single()

  if (error) {
    throw new Error(`Could not save shop settings: ${error.message}`)
  }

  notifyCatalogUpdated()
  return mapShopSettingsRow(data as Record<string, unknown>)
}

export async function attachDemoOrderReceipt(
  orderId: number,
  receiptDataUrl: string,
): Promise<{ uploadedAt: string }> {
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('A valid order_id is required.')
  }
  if (!receiptDataUrl.startsWith('data:image/')) {
    throw new Error('The receipt image format is invalid.')
  }

  hydrateDemoStateFromStorage()
  const record = mockOrders.find((candidate) => candidate.order.order_id === orderId)
  if (!record) {
    throw new Error(`Order #${orderId} does not exist.`)
  }
  if (record.order.order_status !== 'Pending Payment') {
    throw new Error('Receipts can only be attached to orders pending payment verification.')
  }

  const uploadedAt = new Date().toISOString()
  if (record.payment) {
    record.payment.receipt_image_path = receiptDataUrl
    record.payment.receipt_uploaded_at = uploadedAt
  } else {
    record.payment = {
      payment_id: 100 + orderId,
      order_id: orderId,
      verified_by_staff_id: null,
      amount: record.order.total_amount,
      payment_method: 'GCash',
      payment_status: 'Pending Verification',
      paid_at: uploadedAt,
      receipt_image_path: receiptDataUrl,
      receipt_uploaded_at: uploadedAt,
    }
  }

  notifyCatalogUpdated()
  return { uploadedAt }
}

export async function getPaymentReceiptUrl(
  receiptPath: string | null | undefined,
): Promise<string | null> {
  const cleanPath = receiptPath?.trim() ?? ''
  if (!cleanPath) return null

  if (cleanPath.startsWith('data:image/') || cleanPath.startsWith('https://')) {
    return cleanPath
  }

  if (!isSupabaseConfigured) {
    return cleanPath
  }

  const { data, error } = await getSupabaseClient()
    .storage
    .from('payment-receipts')
    .createSignedUrl(cleanPath, 300)

  if (error || !data?.signedUrl) {
    throw new Error(error?.message || 'Could not generate a secure receipt preview link.')
  }

  return data.signedUrl
}