import type { ShopSettings } from '../config/shopConfig'
import type { Product } from '../types/models'
import { normalizePhilippineMobile } from '../utils/publicOrderStock'
import {
  createSafeReceiptStoragePath,
  validateReceiptImageFile,
} from '../utils/securityValidation'
import {
  attachDemoOrderReceipt,
  createOrder,
  getAddOns,
  getDemoPendingReservedInventory,
  getOrderProducts,
  getRecipes,
  getShopSettings,
  type AddOnItem,
  type RecipeMaterialRecord,
} from './flowerShopService'
import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient'

export type PublicFulfillmentType = 'Delivery' | 'Store Pickup'

export interface PublicOrderInput {
  full_name: string
  contact_number: string
  messenger_account: string
  recipient_name?: string | null
  recipient_phone?: string | null
  items: Array<{ product_id: number; quantity: number }>
  add_greeting_card: boolean
  add_satin_ribbon: boolean
  add_on_ids?: number[]
  has_custom_add_ons?: boolean
  gift_message: string
  special_instructions?: string
  fulfillment_type: PublicFulfillmentType
  fulfillment_at: string
  delivery_address: string
  website?: string
}

export interface PublicOrderConfirmation {
  order_id: number
  total_amount: number
  payment_deadline: string
  public_reference?: string | null
}

export type PublicOrderMaterial = Pick<
  RecipeMaterialRecord,
  'inventory_item_id' | 'item_name' | 'quantity_required'
> & {
  quantity_available?: number | null
}

export interface PublicOrderProduct extends Product {
  materials: PublicOrderMaterial[]
  can_make: number | null
}

const DEFAULT_PUBLIC_ADD_ONS: AddOnItem[] = [
  {
    add_on_id: -1,
    name: 'Greeting Card',
    price: 50,
    description: 'Handwritten folded card',
  },
  {
    add_on_id: -2,
    name: 'Satin Ribbon',
    price: 25,
    description: 'Silk-finish wrapping ribbon',
  },
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isMissingRpcError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false
  const message = (error.message ?? '').toLowerCase()
  return (
    error.code === 'PGRST202'
    || error.code === '42883'
    || message.includes('could not find the function')
    || message.includes('does not exist')
  )
}

export async function getPublicShopSettings(): Promise<ShopSettings> {
  return getShopSettings()
}

export async function getPublicAddOns(): Promise<AddOnItem[]> {
  if (!isSupabaseConfigured) {
    return getAddOns()
  }

  const { data, error } = await getSupabaseClient()
    .from('product')
    .select('product_id, product_name, selling_price, product_desc, active')
    .eq('product_type', 'Add-On')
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

  if (!rows.length) {
    return DEFAULT_PUBLIC_ADD_ONS.map((addOn) => ({ ...addOn }))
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

export async function getPublicOrderProducts(): Promise<PublicOrderProduct[]> {
  if (!isSupabaseConfigured) {
    const [recipes, reserved] = await Promise.all([
      getRecipes(),
      getDemoPendingReservedInventory(),
    ])
    return recipes.map(({ product, materials }) => {
      const adjustedMaterials = materials.map(({
        inventory_item_id,
        item_name,
        quantity_required,
        quantity_available,
      }) => {
        const netAvailable = Math.max(
          0,
          quantity_available - (reserved.get(inventory_item_id) ?? 0),
        )
        return {
          inventory_item_id,
          item_name,
          quantity_required,
          quantity_available: netAvailable,
        }
      })

      const canMake = adjustedMaterials.length
        ? Math.max(
            0,
            Math.min(
              ...adjustedMaterials.map((material) =>
                Math.floor((material.quantity_available + 1e-9) / material.quantity_required),
              ),
            ),
          )
        : 0

      return {
        ...product,
        materials: adjustedMaterials,
        can_make: canMake,
      }
    })
  }

  const supabase = getSupabaseClient()
  const [products, materialsResult, availabilityResult, materialAvailabilityResult] =
    await Promise.all([
      getOrderProducts(),
      supabase.rpc('get_public_recipe_materials'),
      supabase.rpc('get_public_product_availability'),
      supabase.rpc('get_public_material_availability'),
    ])

  const { data, error } = materialsResult
  if (error) throw new Error(`Could not load bouquet ingredients: ${error.message}`)
  if (!Array.isArray(data)) throw new Error('The bouquet ingredients response was invalid.')

  const materialAvailableById = new Map<number, number>()
  if (!materialAvailabilityResult.error && Array.isArray(materialAvailabilityResult.data)) {
    for (const row of materialAvailabilityResult.data as unknown[]) {
      if (!isRecord(row)) continue
      const inventoryItemId = Number(row.inventory_item_id)
      const quantityAvailable = Number(row.quantity_available)
      if (
        Number.isInteger(inventoryItemId)
        && inventoryItemId > 0
        && Number.isFinite(quantityAvailable)
      ) {
        materialAvailableById.set(inventoryItemId, Math.max(0, quantityAvailable))
      }
    }
  } else if (
    materialAvailabilityResult.error
    && !isMissingRpcError(materialAvailabilityResult.error)
  ) {
    throw new Error(
      `Could not check material stock: ${materialAvailabilityResult.error.message}`,
    )
  }

  const materialsByProduct = new Map<number, PublicOrderProduct['materials']>()
  for (const row of data as unknown[]) {
    if (!isRecord(row)) throw new Error('The bouquet ingredients response was invalid.')
    const { product_id, inventory_item_id, item_name, quantity_required } = row
    if (typeof product_id !== 'number' || !Number.isInteger(product_id) || product_id <= 0
      || typeof inventory_item_id !== 'number' || !Number.isInteger(inventory_item_id) || inventory_item_id <= 0
      || typeof item_name !== 'string' || !item_name.trim()
      || typeof quantity_required !== 'number' || !Number.isFinite(quantity_required) || quantity_required <= 0) {
      throw new Error('The bouquet ingredients response was invalid.')
    }
    const materials = materialsByProduct.get(product_id) ?? []
    materials.push({
      inventory_item_id,
      item_name,
      quantity_required,
      quantity_available: materialAvailableById.has(inventory_item_id)
        ? materialAvailableById.get(inventory_item_id)!
        : null,
    })
    materialsByProduct.set(product_id, materials)
  }

  const canMakeByProduct = new Map<number, number>()
  if (!availabilityResult.error && Array.isArray(availabilityResult.data)) {
    for (const row of availabilityResult.data as unknown[]) {
      if (!isRecord(row)) continue
      const productId = Number(row.product_id)
      const canMake = Number(row.can_make)
      if (Number.isInteger(productId) && productId > 0 && Number.isFinite(canMake)) {
        canMakeByProduct.set(productId, Math.max(0, Math.floor(canMake)))
      }
    }
  } else if (availabilityResult.error && !isMissingRpcError(availabilityResult.error)) {
    throw new Error(`Could not check bouquet stock: ${availabilityResult.error.message}`)
  }

  return products.map((product) => ({
    ...product,
    materials: materialsByProduct.get(product.product_id) ?? [],
    can_make: canMakeByProduct.has(product.product_id)
      ? canMakeByProduct.get(product.product_id)!
      : null,
  }))
}

async function callPublicOrderViaApi(
  payload: Record<string, unknown>,
  websiteTrap: string,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; code?: string; message?: string }> {
  const response = await fetch('/api/public-order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, website: websiteTrap }),
  })
  const parsed = (await response.json().catch(() => null)) as
    | { code?: string; message?: string; hint?: string }
    | unknown[]
    | null

  if (response.ok) {
    return { ok: true, data: parsed }
  }
  const errObj = !Array.isArray(parsed) && parsed && typeof parsed === 'object' ? parsed : null
  return {
    ok: false,
    status: response.status,
    code: typeof errObj?.code === 'string' ? errObj.code : undefined,
    message: typeof errObj?.message === 'string' ? errObj.message : response.statusText,
  }
}

export async function placePublicOrder(
  input: PublicOrderInput,
): Promise<PublicOrderConfirmation> {
  const positiveAddOnIds = [
    ...new Set((input.add_on_ids ?? []).filter((id) => Number.isInteger(id) && id > 0)),
  ]
  const normalizedPhone = normalizePhilippineMobile(input.contact_number) || input.contact_number.trim()
  const specialInstructions = input.special_instructions?.trim() ?? ''

  if (!isSupabaseConfigured) {
    const availableAddOns = await getAddOns()
    const selectedIdSet = new Set(positiveAddOnIds)
    const matchedAddOns = availableAddOns
      .filter((addOn) => selectedIdSet.has(addOn.add_on_id))
      .map((addOn) => ({ label: addOn.name, amount: addOn.price }))

    if (matchedAddOns.length === 0) {
      if (input.add_greeting_card) {
        matchedAddOns.push({ label: 'Greeting Card', amount: 50 })
      }
      if (input.add_satin_ribbon) {
        matchedAddOns.push({ label: 'Satin Ribbon', amount: 25 })
      }
    }

    const cleanGiftMessage = input.gift_message
      .split(/\r?\n/)
      .filter((line) => !(input.recipient_name && /^Recipient:/i.test(line.trim())))
      .join('\n')
      .trim()

    const created = await createOrder({
      customer_name: input.full_name,
      customer_phone: normalizedPhone,
      messenger_account: input.messenger_account,
      recipient_name: input.recipient_name ?? null,
      recipient_phone: input.recipient_phone ?? null,
      items: input.items,
      add_ons: matchedAddOns,
      gift_message: cleanGiftMessage,
      customization_notes: specialInstructions,
      fulfillment_type: input.fulfillment_type === 'Delivery' ? 'Delivery' : 'Pick-up',
      fulfillment_date: input.fulfillment_at,
      delivery_address: input.fulfillment_type === 'Delivery' ? input.delivery_address : null,
      payment_status: 'Pending Verification',
      payment_method: 'GCash',
    })

    return {
      order_id: created.order.order_id,
      total_amount: created.order.total_amount,
      payment_deadline: created.order.payment_deadline,
      public_reference: created.order.public_reference ?? null,
    }
  }

  const supabase = getSupabaseClient()
  const basePayload = {
    p_full_name: input.full_name,
    p_contact_number: normalizedPhone,
    p_messenger_account: input.messenger_account,
    p_items: input.items,
    p_add_greeting_card: input.add_greeting_card,
    p_add_satin_ribbon: input.add_satin_ribbon,
    p_gift_message: input.gift_message,
    p_fulfillment_type: input.fulfillment_type,
    p_fulfillment_at: input.fulfillment_at,
    p_delivery_address: input.delivery_address,
  }
  const fullPayload = {
    ...basePayload,
    p_add_on_ids: positiveAddOnIds,
    p_special_instructions: specialInstructions,
  }

  let data: unknown = null
  let error: { code?: string; message?: string } | null = null

  if (import.meta.env.PROD) {
    const apiResult = await callPublicOrderViaApi(fullPayload, input.website ?? '').catch(() => null)
    if (apiResult?.ok) {
      data = apiResult.data
    } else if (apiResult && apiResult.status !== 404 && apiResult.status !== 405 && apiResult.status !== 503) {
      error = { code: apiResult.code, message: apiResult.message }
    } else {
      const rpcResult = await supabase.rpc('place_public_customer_order', fullPayload)
      data = rpcResult.data
      error = rpcResult.error
    }
  } else {
    const rpcResult = await supabase.rpc('place_public_customer_order', fullPayload)
    data = rpcResult.data
    error = rpcResult.error
  }

  if (error && isMissingRpcError(error)) {
    const fallbackGiftMessage = [
      specialInstructions ? `Special instructions: ${specialInstructions}` : '',
      input.gift_message,
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 4000)

    const elevenArgResult = await supabase.rpc('place_public_customer_order', {
      ...basePayload,
      p_gift_message: fallbackGiftMessage,
      p_add_on_ids: positiveAddOnIds,
    })
    data = elevenArgResult.data
    error = elevenArgResult.error

    if (error && isMissingRpcError(error)) {
      if (input.has_custom_add_ons) {
        throw new Error(
          'Custom add-ons require running database/security_and_improvements.sql in Supabase first.',
        )
      }
      const legacyResult = await supabase.rpc('place_public_customer_order', {
        ...basePayload,
        p_gift_message: fallbackGiftMessage,
      })
      data = legacyResult.data
      error = legacyResult.error
    }
  }

  if (error) {
    throw new Error(`Could not place your order: ${error.message ?? 'Unknown error'}`)
  }

  const row: unknown = Array.isArray(data) ? data[0] : data
  if (!isRecord(row)) {
    throw new Error('The order was submitted but no confirmation details were returned.')
  }

  const orderId = Number(row.order_id)
  const totalAmount = Number(row.total_amount)
  const paymentDeadline = row.payment_deadline
  const publicReference = typeof row.public_reference === 'string' ? row.public_reference : null
  if (
    !Number.isInteger(orderId)
    || !Number.isFinite(totalAmount)
    || typeof paymentDeadline !== 'string'
  ) {
    throw new Error('The order was submitted but its confirmation details were invalid.')
  }

  return {
    order_id: orderId,
    total_amount: totalAmount,
    payment_deadline: paymentDeadline,
    public_reference: publicReference,
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(new Error('Could not read the selected receipt screenshot.'))
    reader.readAsDataURL(file)
  })
}

async function compressImageForDemoStorage(file: File): Promise<string> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return readFileAsDataUrl(file)
  }

  const objectUrl = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Could not decode receipt image.'))
      img.src = objectUrl
    })

    const maxSide = 1200
    const scale = Math.min(1, maxSide / Math.max(image.width || 1, image.height || 1))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (!ctx) return readFileAsDataUrl(file)
    ctx.drawImage(image, 0, 0, width, height)
    const compressed = canvas.toDataURL('image/jpeg', 0.8)
    return compressed.startsWith('data:image/') ? compressed : readFileAsDataUrl(file)
  } catch {
    return readFileAsDataUrl(file)
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export async function uploadPublicOrderReceipt(params: {
  orderId: number
  publicReference?: string | null
  file: File
}): Promise<{ uploadedAt: string; previewUrl: string }> {
  const validation = validateReceiptImageFile(params.file)
  if (!validation.ok) {
    throw new Error(validation.error)
  }

  if (!isSupabaseConfigured) {
    const dataUrl = await compressImageForDemoStorage(params.file)
    const { uploadedAt } = await attachDemoOrderReceipt(params.orderId, dataUrl)
    return { uploadedAt, previewUrl: dataUrl }
  }

  const supabase = getSupabaseClient()
  const path = createSafeReceiptStoragePath(params.orderId, validation.extension)
  const { error: uploadError } = await supabase
    .storage
    .from('payment-receipts')
    .upload(path, params.file, {
      upsert: false,
      contentType: params.file.type,
    })

  if (uploadError) {
    if (uploadError.message.toLowerCase().includes('bucket') || uploadError.message.toLowerCase().includes('not found')) {
      throw new Error(
        'Payment receipt storage is not set up yet. Run database/security_and_improvements.sql in Supabase first.',
      )
    }
    throw new Error(`Could not upload receipt screenshot: ${uploadError.message}`)
  }

  const { data: uploadedAtData, error: rpcError } = await supabase.rpc(
    'attach_public_payment_receipt',
    {
      p_order_id: params.orderId,
      p_public_reference: params.publicReference ?? '',
      p_receipt_path: path,
    },
  )

  if (rpcError) {
    if (isMissingRpcError(rpcError)) {
      throw new Error(
        'Receipt upload requires running the latest database/security_and_improvements.sql migration in Supabase.',
      )
    }
    throw new Error(`Could not attach receipt to order: ${rpcError.message}`)
  }

  return {
    uploadedAt: typeof uploadedAtData === 'string' && uploadedAtData.trim()
      ? uploadedAtData
      : new Date().toISOString(),
    previewUrl: URL.createObjectURL(params.file),
  }
}
