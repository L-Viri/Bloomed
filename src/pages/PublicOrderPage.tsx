import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router-dom'
import { Check, Copy, Expand, Flower2, LockKeyhole, Minus, Plus, RefreshCw, Search, Upload, X } from 'lucide-react'
import RecipeThumbnail from '../components/RecipeThumbnail'
import { SHOP_CONFIG, type ShopSettings } from '../config/shopConfig'
import {
  CATALOG_UPDATED_EVENT,
  DEMO_STATE_STORAGE_KEY,
  type AddOnItem,
} from '../services/flowerShopService'
import {
  getPublicAddOns,
  getPublicOrderProducts,
  getPublicShopSettings,
  placePublicOrder,
  uploadPublicOrderReceipt,
  type PublicFulfillmentType,
  type PublicOrderConfirmation,
  type PublicOrderProduct,
} from '../services/publicOrderService'
import { calculateOrderPricing } from '../utils/orderPricing'
import {
  getPublicAdditionalCanMake,
  getPublicCommittedInventory,
  getPublicMaxQuantityForProduct,
  hasPublicSelectionStockShortage,
  isValidPhilippineMobile,
  normalizePhilippineMobile,
  sortPublicProductsForPicker,
} from '../utils/publicOrderStock'
import { validateFulfillmentSchedule } from '../utils/scheduleValidation'

const MANILA_TIME_ZONE = 'Asia/Manila'
const CATALOG_PAGE_SIZE = 20
const LAST_ORDER_STORAGE_KEY = 'bloomed:last-public-order-v1'

interface StoredPublicConfirmation {
  confirmation: PublicOrderConfirmation
  itemsSummary: string
  receiptUploadedAt?: string | null
}

function readStoredConfirmation(): StoredPublicConfirmation | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(LAST_ORDER_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as StoredPublicConfirmation
    if (
      parsed?.confirmation
      && Number.isInteger(parsed.confirmation.order_id)
      && Number.isFinite(parsed.confirmation.total_amount)
      && typeof parsed.confirmation.payment_deadline === 'string'
    ) {
      return parsed
    }
    return null
  } catch {
    return null
  }
}

function writeStoredConfirmation(value: StoredPublicConfirmation | null): void {
  if (typeof window === 'undefined') return
  try {
    if (!value) {
      window.sessionStorage.removeItem(LAST_ORDER_STORAGE_KEY)
    } else {
      window.sessionStorage.setItem(LAST_ORDER_STORAGE_KEY, JSON.stringify(value))
    }
  } catch {
    // Ignore storage errors.
  }
}

function formatHourRangeLabel(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24
  const period = normalized >= 12 ? 'PM' : 'AM'
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12
  return `${hour12}:00 ${period}`
}

function formatTimeInputBound(hour: number): string {
  return `${String(Math.max(0, Math.min(23, hour))).padStart(2, '0')}:00`
}

const inputClassName =
  'w-full rounded-xl border border-[#e4e6ec] bg-white px-3 py-2.5 text-sm text-[#19253a] outline-none placeholder:text-[#8b93a5] focus:border-[#d64a50] focus:ring-2 focus:ring-[#f7dadd]'
const currencyFormatter = new Intl.NumberFormat('en-PH', {
  style: 'currency',
  currency: 'PHP',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
})

function formatCurrency(amount: number): string {
  return currencyFormatter.format(amount)
}

function manilaDateString(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: MANILA_TIME_ZONE })
}

function getDefaultTomorrowDate(): string {
  return manilaDateString(new Date(Date.now() + 24 * 60 * 60 * 1000))
}

function isWithinCooldown(lastAt: number): boolean {
  return lastAt > 0 && Date.now() - lastAt < 5000
}

function getNowTimestamp(): number {
  return Date.now()
}

function parseTimestampAsUtc(timestamp: string): Date {
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
  const isoTimestamp = timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T')
  return new Date(hasTimezone ? isoTimestamp : `${isoTimestamp}Z`)
}

function PublicOrderPage() {
  useEffect(() => {
    document.title = 'Order Form — KCLN Flower Shop'
  }, [])

  const [products, setProducts] = useState<PublicOrderProduct[]>([])
  const [availableAddOns, setAvailableAddOns] = useState<AddOnItem[]>([])
  const [shopSettings, setShopSettings] = useState<ShopSettings>(() => ({ ...SHOP_CONFIG }))
  const [isLoadingProducts, setIsLoadingProducts] = useState(true)
  const [isRefreshingProducts, setIsRefreshingProducts] = useState(false)
  const [refreshFeedback, setRefreshFeedback] = useState('')
  const [productError, setProductError] = useState('')
  const hasInitializedAddOnsRef = useRef(false)
  const [search, setSearch] = useState('')
  const [recipeFilter, setRecipeFilter] = useState<string>('In Stock')
  const [visibleCatalogLimit, setVisibleCatalogLimit] = useState(CATALOG_PAGE_SIZE)
  const [isCatalogOpen, setIsCatalogOpen] = useState(false)
  const [expandedProductIds, setExpandedProductIds] = useState<Record<number, boolean>>({})
  const [quantities, setQuantities] = useState<Record<number, number>>({})
  const [selectedAddOnIds, setSelectedAddOnIds] = useState<number[]>([])
  const [giftMessage, setGiftMessage] = useState('')
  const [specialInstructions, setSpecialInstructions] = useState('')
  const [honeypotWebsite, setHoneypotWebsite] = useState('')
  const [lastSubmittedAt, setLastSubmittedAt] = useState(0)
  const [fulfillmentType, setFulfillmentType] = useState<PublicFulfillmentType>('Delivery')
  const [fullName, setFullName] = useState('')
  const [contactNumber, setContactNumber] = useState('')
  const [messengerAccount, setMessengerAccount] = useState('')
  const [sameAsBuyer, setSameAsBuyer] = useState(true)
  const [recipientName, setRecipientName] = useState('')
  const [recipientContactNumber, setRecipientContactNumber] = useState('')
  const [minimumDate] = useState(() => manilaDateString(new Date()))
  const [preferredDate, setPreferredDate] = useState(() => getDefaultTomorrowDate())
  const [preferredTime, setPreferredTime] = useState('15:00')
  const [deliveryAddress, setDeliveryAddress] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [initialStoredConfirmation] = useState(() => readStoredConfirmation())
  const [confirmation, setConfirmation] = useState<PublicOrderConfirmation | null>(
    () => initialStoredConfirmation?.confirmation ?? null,
  )
  const [confirmationItemsSummary, setConfirmationItemsSummary] = useState<string>(
    () => initialStoredConfirmation?.itemsSummary ?? '',
  )
  const [receiptUploadedAt, setReceiptUploadedAt] = useState<string | null>(
    () => initialStoredConfirmation?.receiptUploadedAt ?? null,
  )
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null)
  const [isUploadingReceipt, setIsUploadingReceipt] = useState(false)
  const [receiptUploadError, setReceiptUploadError] = useState('')
  const [isReceiptLightboxOpen, setIsReceiptLightboxOpen] = useState(false)
  const receiptFileInputRef = useRef<HTMLInputElement | null>(null)
  const [copiedTarget, setCopiedTarget] = useState<'gcash' | 'summary' | null>(null)

  const applyCatalogSnapshot = useCallback((
    activeProducts: PublicOrderProduct[],
    addOns: AddOnItem[],
    nextSettings?: ShopSettings,
  ) => {
    setProducts(activeProducts)
    setAvailableAddOns(addOns)
    if (nextSettings) {
      setShopSettings(nextSettings)
    }

    const validAddOnIds = new Set(addOns.map((addOn) => addOn.add_on_id))
    setSelectedAddOnIds((current) => {
      if (!hasInitializedAddOnsRef.current) {
        hasInitializedAddOnsRef.current = true
        const greeting = addOns.find((addOn) => /greeting\s*card/i.test(addOn.name))
        return greeting ? [greeting.add_on_id] : []
      }
      return current.filter((id) => validAddOnIds.has(id))
    })

    const productById = new Map(activeProducts.map((product) => [product.product_id, product]))
    setQuantities((current) => {
      const next: Record<number, number> = {}
      let changed = false
      for (const [rawId, qty] of Object.entries(current)) {
        const productId = Number(rawId)
        const product = productById.get(productId)
        if (!product || product.can_make === 0 || qty <= 0) {
          changed = true
          continue
        }
        const capped = product.can_make !== null ? Math.min(qty, product.can_make) : qty
        if (capped !== qty) changed = true
        if (capped > 0) next[productId] = capped
      }
      return changed ? next : current
    })

    const availableCount = activeProducts.filter(
      (product) => product.can_make === null || product.can_make > 0,
    ).length
    if (availableCount === 0) {
      setRecipeFilter((current) => (current === 'In Stock' ? 'All' : current))
    }
    setProductError('')
  }, [])

  const fetchCatalog = useCallback(async () => {
    const [activeProducts, addOns, nextSettings] = await Promise.all([
      getPublicOrderProducts(),
      getPublicAddOns(),
      getPublicShopSettings(),
    ])
    return { activeProducts, addOns, nextSettings }
  }, [])

  const refreshCatalog = useCallback(async () => {
    setIsRefreshingProducts(true)
    setRefreshFeedback('')
    try {
      const [{ activeProducts, addOns, nextSettings }] = await Promise.all([
        fetchCatalog(),
        new Promise<void>((resolve) => {
          window.setTimeout(resolve, 300)
        }),
      ])
      applyCatalogSnapshot(activeProducts, addOns, nextSettings)
      setRefreshFeedback('Updated')
    } catch (error: unknown) {
      setProductError(
        error instanceof Error ? error.message : 'Could not load bouquets right now.',
      )
    } finally {
      setIsLoadingProducts(false)
      setIsRefreshingProducts(false)
    }
  }, [applyCatalogSnapshot, fetchCatalog])

  useEffect(() => {
    if (!refreshFeedback) return
    const timer = window.setTimeout(() => setRefreshFeedback(''), 2500)
    return () => window.clearTimeout(timer)
  }, [refreshFeedback])

  useEffect(() => {
    if (!copiedTarget) return
    const timer = window.setTimeout(() => setCopiedTarget(null), 2000)
    return () => window.clearTimeout(timer)
  }, [copiedTarget])

  useEffect(() => {
    if (!receiptPreviewUrl || !receiptPreviewUrl.startsWith('blob:')) return
    return () => URL.revokeObjectURL(receiptPreviewUrl)
  }, [receiptPreviewUrl])

  useEffect(() => {
    if (!isReceiptLightboxOpen) return
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setIsReceiptLightboxOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isReceiptLightboxOpen])

  useEffect(() => {
    let active = true
    void fetchCatalog()
      .then(({ activeProducts, addOns, nextSettings }) => {
        if (!active) return
        applyCatalogSnapshot(activeProducts, addOns, nextSettings)
      })
      .catch((error: unknown) => {
        if (active) {
          setProductError(
            error instanceof Error ? error.message : 'Could not load bouquets right now.',
          )
        }
      })
      .finally(() => {
        if (active) {
          setIsLoadingProducts(false)
        }
      })

    const syncCatalogSilently = () => {
      void fetchCatalog()
        .then(({ activeProducts, addOns, nextSettings }) => {
          if (active) {
            applyCatalogSnapshot(activeProducts, addOns, nextSettings)
          }
        })
        .catch(() => {
          // Keep current view if background sync fails.
        })
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === CATALOG_UPDATED_EVENT || event.key === DEMO_STATE_STORAGE_KEY) {
        syncCatalogSilently()
      }
    }

    window.addEventListener(CATALOG_UPDATED_EVENT, syncCatalogSilently)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('focus', syncCatalogSilently)

    return () => {
      active = false
      window.removeEventListener(CATALOG_UPDATED_EVENT, syncCatalogSilently)
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('focus', syncCatalogSilently)
    }
  }, [applyCatalogSnapshot, fetchCatalog])

  const sortedProducts = useMemo(() => sortPublicProductsForPicker(products), [products])

  const productTypes = useMemo(() => {
    const types = new Set<string>()
    for (const product of sortedProducts) {
      const type = product.product_type.trim()
      if (type) types.add(type)
    }
    return [...types].sort((first, second) => first.localeCompare(second))
  }, [sortedProducts])

  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const product of sortedProducts) {
      const type = product.product_type.trim()
      if (type) counts.set(type, (counts.get(type) ?? 0) + 1)
    }
    return counts
  }, [sortedProducts])

  const inStockCount = useMemo(
    () => sortedProducts.filter((product) => product.can_make === null || product.can_make > 0).length,
    [sortedProducts],
  )

  const visibleProducts = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return sortedProducts.filter((product) => {
      if (recipeFilter === 'In Stock') {
        if (product.can_make === 0) return false
      } else if (recipeFilter !== 'All') {
        if (product.product_type.trim() !== recipeFilter) return false
      }
      if (!normalizedSearch) return true
      const searchable = `${product.product_name} ${product.product_type} ${product.product_desc} ${product.materials.map((material) => material.item_name).join(' ')}`.toLowerCase()
      return searchable.includes(normalizedSearch)
    })
  }, [recipeFilter, search, sortedProducts])

  const displayedCatalogProducts = useMemo(
    () => visibleProducts.slice(0, visibleCatalogLimit),
    [visibleProducts, visibleCatalogLimit],
  )

  const selectedProducts = useMemo(
    () => sortedProducts
      .filter((product) => (quantities[product.product_id] ?? 0) > 0)
      .map((product) => ({ product, quantity: quantities[product.product_id] })),
    [sortedProducts, quantities],
  )

  const totalSelectedCount = selectedProducts.reduce((count, item) => count + item.quantity, 0)
  const committedInventory = useMemo(
    () => getPublicCommittedInventory(sortedProducts, quantities),
    [sortedProducts, quantities],
  )
  const hasStockShortage = useMemo(
    () => hasPublicSelectionStockShortage(sortedProducts, quantities),
    [sortedProducts, quantities],
  )

  const selectedAddOns = useMemo(() => {
    const selectedSet = new Set(selectedAddOnIds)
    return availableAddOns.filter((addOn) => selectedSet.has(addOn.add_on_id))
  }, [availableAddOns, selectedAddOnIds])

  const showCardMessage = selectedAddOns.some((addOn) => /card|note/i.test(addOn.name))

  const pricing = calculateOrderPricing(
    selectedProducts.map(({ product, quantity }) => ({
      product_id: product.product_id,
      product_name: product.product_name,
      selling_price: product.selling_price,
      quantity,
    })),
    {
      addOns: selectedAddOns.map((addOn) => ({
        label: addOn.name,
        amount: addOn.price,
      })),
      fulfillmentType,
      deliveryFee: shopSettings.deliveryFee,
    },
  )

  function toggleAddOn(addOnId: number): void {
    setSelectedAddOnIds((current) => (
      current.includes(addOnId)
        ? current.filter((id) => id !== addOnId)
        : [...current, addOnId]
    ))
  }

  function updateQuantity(productId: number, rawQuantity: number): void {
    const product = products.find((candidate) => candidate.product_id === productId)
    if (!product) return
    const nextQty = Math.floor(rawQuantity)
    const maxAllowed = getPublicMaxQuantityForProduct(product, products, quantities)

    setQuantities((current) => {
      if (!Number.isFinite(nextQty) || nextQty <= 0 || maxAllowed <= 0) {
        const next = { ...current }
        delete next[productId]
        return next
      }
      return {
        ...current,
        [productId]: Math.min(nextQty, maxAllowed),
      }
    })
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setSubmitError('')

    if (honeypotWebsite.trim()) {
      setSubmitError('Unable to submit order. Please try again.')
      return
    }
    if (isWithinCooldown(lastSubmittedAt)) {
      setSubmitError('Please wait a few seconds before submitting another order.')
      return
    }
    if (!selectedProducts.length) {
      setSubmitError('Choose at least one bouquet before placing your order.')
      return
    }
    if (hasStockShortage) {
      setSubmitError('Selected bouquets exceed available stem stock. Please adjust quantities.')
      return
    }

    const nameParts = fullName.trim().split(/\s+/).filter(Boolean)
    if (nameParts.length < 2) {
      setSubmitError('Enter your first and last name.')
      return
    }

    const normalizedContact = normalizePhilippineMobile(contactNumber)
    if (!isValidPhilippineMobile(normalizedContact)) {
      setSubmitError('Enter a valid 11-digit mobile number starting with 09.')
      return
    }

    const normalizedRecipientPhone = normalizePhilippineMobile(recipientContactNumber)
    if (!sameAsBuyer) {
      if (!recipientName.trim()) {
        setSubmitError('Enter the recipient’s name.')
        return
      }
      if (!isValidPhilippineMobile(normalizedRecipientPhone)) {
        setSubmitError('Enter a valid 11-digit recipient contact number starting with 09.')
        return
      }
    }

    const scheduledAt = new Date(`${preferredDate}T${preferredTime}:00+08:00`)
    const scheduleCheck = validateFulfillmentSchedule(scheduledAt, {
      openHour: shopSettings.openHour,
      closeHour: shopSettings.closeHour,
      minLeadMinutes: shopSettings.minLeadTimeMinutes,
    })
    if (!scheduleCheck.ok) {
      setSubmitError(scheduleCheck.error)
      return
    }

    const activeGiftMessage = showCardMessage ? giftMessage.trim() : ''
    const recipientNote = sameAsBuyer
      ? ''
      : `Recipient: ${recipientName.trim()} · ${normalizedRecipientPhone}`
    const combinedGiftMessage = [activeGiftMessage, recipientNote].filter(Boolean).join('\n')
    if (combinedGiftMessage.length > 4000) {
      setSubmitError('The card message and recipient details together must be 4,000 characters or fewer.')
      return
    }

    const addGreetingCardSelected = selectedAddOns.some(
      (addOn) => addOn.name.trim().toLowerCase() === 'greeting card',
    )
    const addSatinRibbonSelected = selectedAddOns.some(
      (addOn) => addOn.name.trim().toLowerCase() === 'satin ribbon',
    )
    const hasCustomAddOns = selectedAddOns.some((addOn) => {
      const lower = addOn.name.trim().toLowerCase()
      return lower !== 'greeting card' && lower !== 'satin ribbon'
    })

    setIsSubmitting(true)
    try {
      const result = await placePublicOrder({
        full_name: fullName.trim(),
        contact_number: normalizedContact,
        messenger_account: messengerAccount.trim(),
        recipient_name: sameAsBuyer ? null : recipientName.trim(),
        recipient_phone: sameAsBuyer ? null : normalizedRecipientPhone,
        items: selectedProducts.map(({ product, quantity }) => ({
          product_id: product.product_id,
          quantity,
        })),
        add_greeting_card: addGreetingCardSelected,
        add_satin_ribbon: addSatinRibbonSelected,
        add_on_ids: selectedAddOns
          .filter((addOn) => addOn.add_on_id > 0)
          .map((addOn) => addOn.add_on_id),
        has_custom_add_ons: hasCustomAddOns,
        gift_message: combinedGiftMessage,
        special_instructions: specialInstructions.trim(),
        fulfillment_type: fulfillmentType,
        fulfillment_at: scheduledAt.toISOString(),
        delivery_address: deliveryAddress.trim(),
        website: honeypotWebsite,
      })
      const itemsSummary = selectedProducts
        .map(({ product, quantity }) => `${quantity}x ${product.product_name}`)
        .join(', ')
      writeStoredConfirmation({ confirmation: result, itemsSummary, receiptUploadedAt: null })
      setLastSubmittedAt(getNowTimestamp())
      setConfirmationItemsSummary(itemsSummary)
      setReceiptUploadedAt(null)
      setReceiptPreviewUrl(null)
      setReceiptUploadError('')
      setConfirmation(result)
    } catch (error: unknown) {
      setSubmitError(error instanceof Error ? error.message : 'Could not place your order.')
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleReceiptFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || !confirmation) return

    setReceiptUploadError('')
    setIsUploadingReceipt(true)
    try {
      const uploaded = await uploadPublicOrderReceipt({
        orderId: confirmation.order_id,
        publicReference: confirmation.public_reference,
        file,
      })
      setReceiptUploadedAt(uploaded.uploadedAt)
      setReceiptPreviewUrl(uploaded.previewUrl)
      writeStoredConfirmation({
        confirmation,
        itemsSummary: confirmationItemsSummary,
        receiptUploadedAt: uploaded.uploadedAt,
      })
    } catch (error: unknown) {
      setReceiptUploadError(
        error instanceof Error ? error.message : 'Could not upload receipt screenshot.',
      )
    } finally {
      setIsUploadingReceipt(false)
    }
  }

  if (confirmation) {
    const orderReference =
      confirmation.public_reference?.trim() || `#${String(confirmation.order_id).padStart(4, '0')}`
    const summaryCopyText = [
      `${shopSettings.shopName} Order ${orderReference}`,
      confirmationItemsSummary ? `Items: ${confirmationItemsSummary}` : '',
      `Total: ${formatCurrency(confirmation.total_amount)}`,
      `GCash: ${shopSettings.gcashNumber} (${shopSettings.gcashAccountName})`,
    ]
      .filter(Boolean)
      .join('\n')

    return (
      <main className="min-h-dvh bg-[#fff9f9] px-3 py-6 text-[#19253a] sm:px-6 sm:py-12">
        <section className="mx-auto max-w-xl overflow-hidden rounded-[24px] border border-[#eadfe1] bg-white shadow-sm">
          <div className="bg-[url('/header-bg.png')] bg-cover bg-center px-6 py-9 text-white sm:px-10">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-serif text-3xl">{shopSettings.shopName}</p>
                <p className="mt-1 text-sm">Handcrafted arrangements made fresh to order</p>
              </div>
              <Link
                to="/login"
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/35 bg-white/15 px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:text-xs"
              >
                <LockKeyhole size={13} aria-hidden="true" />
                <span>Admin Login</span>
              </Link>
            </div>
          </div>
          <div className="px-5 py-8 text-center sm:px-10">
            <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#e6f8ed] text-[#208c51]">
              <Check aria-hidden="true" size={28} />
            </span>
            <h1 className="mt-4 text-xl font-bold">Your order is placed!</h1>
            <p className="mt-2 text-sm leading-6 text-[#667085]">
              Send your GCash payment and attach your receipt screenshot below (or send it via Messenger)
              before the deadline. The owner will verify your payment and confirm your order.
            </p>
            <div className="mt-6 rounded-2xl bg-[#fff4f4] p-4 text-left">
              <div className="flex justify-between gap-3 text-sm">
                <span>Order reference</span>
                <strong>{orderReference}</strong>
              </div>
              {confirmationItemsSummary && (
                <p className="mt-2 text-xs text-[#667085]">
                  Items: {confirmationItemsSummary}
                </p>
              )}
              <div className="mt-3 flex justify-between gap-3 border-t border-[#f1dfe1] pt-3 text-sm">
                <span>Total amount</span>
                <strong>{formatCurrency(confirmation.total_amount)}</strong>
              </div>
              <p className="mt-3 text-xs leading-5 text-[#667085]">
                Payment deadline: {new Intl.DateTimeFormat('en-PH', {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                  timeZone: MANILA_TIME_ZONE,
                }).format(parseTimestampAsUtc(confirmation.payment_deadline))}
              </p>
            </div>
            <p className="mt-4 text-sm font-medium text-[#19253a]">
              GCash: {shopSettings.gcashNumber} · {shopSettings.gcashAccountName}
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(shopSettings.gcashNumber)
                  setCopiedTarget('gcash')
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#eadfe1] bg-white px-3.5 py-2 text-xs font-medium text-[#19253a] transition-colors hover:bg-[#fff3f3]"
              >
                <Copy size={13} aria-hidden="true" />
                {copiedTarget === 'gcash' ? 'GCash Copied!' : 'Copy GCash Number'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(summaryCopyText)
                  setCopiedTarget('summary')
                }}
                className="inline-flex items-center gap-1.5 rounded-full border border-[#eadfe1] bg-white px-3.5 py-2 text-xs font-medium text-[#19253a] transition-colors hover:bg-[#fff3f3]"
              >
                <Copy size={13} aria-hidden="true" />
                {copiedTarget === 'summary' ? 'Summary Copied!' : 'Copy Order Summary'}
              </button>
            </div>

            <div className="mt-5 rounded-2xl border border-[#f1dfe1] bg-[#fffafa] p-4 text-left">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#19253a]">
                    Payment Receipt Screenshot
                  </h2>
                  <p className="mt-0.5 text-xs text-[#667085]">
                    Upload your GCash transfer screenshot so the shop can verify and approve faster.
                  </p>
                </div>
                {receiptUploadedAt && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#e6f8ed] px-2.5 py-1 text-[11px] font-semibold text-[#16803c]">
                    <Check size={12} aria-hidden="true" />
                    Attached
                  </span>
                )}
              </div>

              <input
                ref={receiptFileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                onChange={(event) => void handleReceiptFileChange(event)}
              />

              {receiptUploadedAt ? (
                <div className="mt-3 space-y-3">
                  <div className="rounded-xl border border-[#ccebd7] bg-[#f4fbf6] px-3 py-2.5 text-xs text-[#166534]">
                    Receipt uploaded on{' '}
                    {new Intl.DateTimeFormat('en-PH', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: MANILA_TIME_ZONE,
                    }).format(parseTimestampAsUtc(receiptUploadedAt))}
                    .
                  </div>
                  {receiptPreviewUrl && (
                    <div className="relative overflow-hidden rounded-xl border border-[#eadfe1] bg-white">
                      <img
                        src={receiptPreviewUrl}
                        alt={`Uploaded GCash payment receipt for ${orderReference}`}
                        className="max-h-56 w-full object-contain bg-[#fffafa]"
                      />
                      <button
                        type="button"
                        onClick={() => setIsReceiptLightboxOpen(true)}
                        className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full border border-[#eadfe1] bg-white/95 px-2.5 py-1 text-[11px] font-medium text-[#19253a] shadow-sm transition-colors hover:bg-white"
                      >
                        <Expand size={12} aria-hidden="true" />
                        View Full Image
                      </button>
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={isUploadingReceipt}
                    onClick={() => receiptFileInputRef.current?.click()}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#eadfe1] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#19253a] transition-colors hover:bg-[#fff3f3] disabled:opacity-60"
                  >
                    <Upload size={14} aria-hidden="true" />
                    {isUploadingReceipt ? 'Uploading new receipt…' : 'Replace Receipt Screenshot'}
                  </button>
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-dashed border-[#e7c5c9] bg-white p-4 text-center">
                  <button
                    type="button"
                    disabled={isUploadingReceipt}
                    onClick={() => receiptFileInputRef.current?.click()}
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-full bg-[#fdf2f3] px-4 py-2 text-xs font-semibold text-[#a92f35] transition-colors hover:bg-[#f9e1e3] disabled:cursor-wait disabled:opacity-60"
                  >
                    <Upload size={14} aria-hidden="true" />
                    {isUploadingReceipt ? 'Uploading receipt…' : 'Upload GCash Receipt Screenshot'}
                  </button>
                  <p className="mt-2 text-[11px] text-[#667085]">
                    JPG, PNG, or WebP · Max 5 MB
                  </p>
                </div>
              )}

              {receiptUploadError && (
                <p role="alert" className="mt-2.5 rounded-xl bg-[#fff1f1] px-3 py-2 text-xs text-[#b42318]">
                  {receiptUploadError}
                </p>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                writeStoredConfirmation(null)
                setConfirmation(null)
                setConfirmationItemsSummary('')
                setReceiptUploadedAt(null)
                setReceiptPreviewUrl(null)
                setReceiptUploadError('')
                setIsReceiptLightboxOpen(false)
                setQuantities({})
                setGiftMessage('')
                setSpecialInstructions('')
                setSubmitError('')
                void refreshCatalog()
              }}
              className="mt-5 min-h-11 w-full rounded-full bg-[#d64a50] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#bd3f45]"
            >
              Place Another Order
            </button>
          </div>
        </section>
        {isReceiptLightboxOpen && receiptPreviewUrl && createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Receipt screenshot for ${orderReference}`}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#231015]/80 p-4 backdrop-blur-xs"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) {
                setIsReceiptLightboxOpen(false)
              }
            }}
          >
            <div className="relative max-h-[90dvh] w-full max-w-2xl overflow-hidden rounded-2xl bg-white p-3 shadow-2xl">
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <p className="text-xs font-semibold text-[#19253a]">
                  Payment Receipt · {orderReference}
                </p>
                <button
                  type="button"
                  onClick={() => setIsReceiptLightboxOpen(false)}
                  aria-label="Close receipt preview"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[#fff3f3] text-[#19253a] hover:bg-[#f7dadd]"
                >
                  <X size={16} />
                </button>
              </div>
              <img
                src={receiptPreviewUrl}
                alt={`Full GCash payment receipt for ${orderReference}`}
                className="max-h-[78dvh] w-full rounded-xl bg-[#fffafa] object-contain"
              />
            </div>
          </div>,
          document.body,
        )}
      </main>
    )
  }

  return (
    <main className="min-h-dvh bg-[#fff9f9] px-3 py-3 text-[#19253a] sm:px-6 sm:py-8">
      <form onSubmit={(event) => void handleSubmit(event)} className="mx-auto max-w-xl space-y-4 lg:max-w-5xl lg:space-y-5">
        <header className="overflow-hidden rounded-[20px] bg-[url('/header-bg.png')] bg-cover bg-center px-4 py-5 text-white shadow-sm sm:rounded-[24px] sm:px-7 sm:py-7">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-serif text-[28px] leading-none sm:text-4xl">{shopSettings.shopName}</p>
              <p className="mt-2 text-xs sm:text-sm">
                Handcrafted arrangements made fresh to order
              </p>
            </div>
            <Link
              to="/login"
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/35 bg-white/15 px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:text-xs"
            >
              <LockKeyhole size={13} aria-hidden="true" />
              <span>Admin Login</span>
            </Link>
          </div>
          <p className="mt-3 inline-flex rounded-full border border-white/60 bg-white/15 px-3 py-1 text-[10px] sm:text-xs">
            Same-day &amp; Scheduled Delivery · {shopSettings.shopLocation}
          </p>
        </header>
        <div className="sr-only" aria-hidden="true">
          <label htmlFor="order-website-trap">Leave this field empty</label>
          <input
            id="order-website-trap"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={honeypotWebsite}
            onChange={(event) => setHoneypotWebsite(event.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(340px,0.9fr)] lg:items-start lg:gap-6">
          <div className="space-y-3 lg:space-y-4">
            <section className="rounded-2xl border border-[#e9e5e8] bg-white p-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.04)] sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-sm font-bold sm:text-base">1. Choose Your Bouquet</h1>
                  <p className="text-[11px] text-[#667085]">
                    Select one or more bouquets. Availability adjusts live across shared stems.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <span className="shrink-0 rounded-full bg-[#fff1f1] px-2.5 py-1 text-[10px] font-medium text-[#c33e45]">
                    {totalSelectedCount} Selected
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshCatalog()}
                    disabled={isLoadingProducts || isRefreshingProducts}
                    aria-label="Refresh bouquets"
                    title="Refresh available bouquets"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#eadfe1] bg-white px-2.5 py-1 text-[10px] font-medium text-[#344054] transition-colors hover:bg-[#fff3f3] disabled:opacity-50"
                  >
                    <RefreshCw
                      size={11}
                      aria-hidden="true"
                      className={isRefreshingProducts ? 'animate-spin' : ''}
                    />
                    <span>
                      {isRefreshingProducts
                        ? 'Refreshing…'
                        : refreshFeedback || 'Refresh'}
                    </span>
                  </button>
                </div>
              </div>

              {productError && (
                <p role="alert" className="mt-3 rounded-xl bg-[#fff2f2] p-3 text-xs text-[#b42318]">
                  {productError}
                </p>
              )}

              <div className="mt-3 space-y-2">
                {isLoadingProducts ? (
                  <p className="py-6 text-center text-xs text-[#667085]">Loading bouquets…</p>
                ) : selectedProducts.length ? (
                  <div className="rounded-2xl border border-[#f3d4d6] bg-[#fff8f8] p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#8a2b32]">
                        Selected ({selectedProducts.length}{' '}
                        {selectedProducts.length === 1 ? 'bouquet' : 'bouquets'} · {totalSelectedCount} pcs)
                      </p>
                      <button
                        type="button"
                        onClick={() => setQuantities({})}
                        className="text-[11px] font-medium text-[#667085] underline hover:text-[#c33e45]"
                      >
                        Clear all
                      </button>
                    </div>
                    <div className="mt-2 space-y-2">
                      {selectedProducts.map(({ product, quantity }) => {
                        const maxAllowed = getPublicMaxQuantityForProduct(
                          product,
                          sortedProducts,
                          quantities,
                        )
                        const lineTotal = Math.round(product.selling_price * 100) * quantity / 100
                        return (
                          <div
                            key={product.product_id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#f2dfe1] bg-white px-2.5 py-2"
                          >
                            <div className="flex min-w-0 flex-1 items-center gap-2.5">
                              <RecipeThumbnail
                                imageUrl={product.image_url}
                                name={product.product_name}
                                caption={formatCurrency(product.selling_price)}
                                className="size-11"
                                expandable
                              />
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-[#19253a]">
                                  {product.product_name}
                                </p>
                                <p className="text-[11px] text-[#667085]">
                                  {formatCurrency(product.selling_price)} each · {formatCurrency(lineTotal)}
                                </p>
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <div className="inline-flex h-8 items-center overflow-hidden rounded-full border border-[#f0d7d9] bg-[#fffbfb]">
                                <button
                                  type="button"
                                  aria-label={`Decrease ${product.product_name} quantity`}
                                  onClick={() => updateQuantity(product.product_id, quantity - 1)}
                                  className="flex h-full w-7 items-center justify-center text-[#c33e45] hover:bg-[#fff1f1]"
                                >
                                  <Minus size={12} aria-hidden="true" />
                                </button>
                                <input
                                  type="number"
                                  min={1}
                                  max={Math.max(1, maxAllowed)}
                                  step={1}
                                  aria-label={`${product.product_name} quantity`}
                                  value={quantity}
                                  onChange={(event) => {
                                    const parsed = Number(event.target.value)
                                    if (Number.isFinite(parsed) && parsed >= 1) {
                                      updateQuantity(product.product_id, parsed)
                                    }
                                  }}
                                  className="w-10 bg-transparent text-center text-xs font-semibold text-[#19253a] outline-none"
                                />
                                <button
                                  type="button"
                                  aria-label={`Increase ${product.product_name} quantity`}
                                  disabled={quantity >= maxAllowed}
                                  onClick={() => updateQuantity(product.product_id, quantity + 1)}
                                  className="flex h-full w-7 items-center justify-center text-[#c33e45] hover:bg-[#fff1f1] disabled:cursor-not-allowed disabled:opacity-40"
                                >
                                  <Plus size={12} aria-hidden="true" />
                                </button>
                              </div>
                              <button
                                type="button"
                                aria-label={`Remove ${product.product_name}`}
                                onClick={() => updateQuantity(product.product_id, 0)}
                                className="flex h-7 w-7 items-center justify-center rounded-full text-[#667085] hover:bg-[#fff0f1] hover:text-[#b42318]"
                              >
                                <X size={14} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <p className="rounded-xl border border-dashed border-[#eadfe1] py-5 text-center text-xs text-[#667085]">
                    Choose a bouquet to begin your order.
                  </p>
                )}
              </div>

              {hasStockShortage && (
                <p role="alert" className="mt-2.5 rounded-xl bg-[#fff1f1] px-3 py-2 text-xs text-[#b42318]">
                  Selected bouquets exceed available stem stock. Please reduce quantities before placing your order.
                </p>
              )}

              <button
                type="button"
                onClick={() => setIsCatalogOpen(true)}
                className="mt-3 min-h-10 w-full rounded-full border border-[#d64a50] bg-[#fff3f3] px-4 py-2.5 text-xs font-semibold text-[#c33e45] transition-colors hover:bg-[#ffe7e8]"
              >
                {selectedProducts.length ? 'Add or Edit Bouquets' : 'View All Bouquets'} · {inStockCount} available
              </button>
            </section>

            <section className="rounded-2xl border border-[#e9e5e8] bg-white p-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.04)] sm:p-5">
              <h2 className="text-sm font-bold sm:text-base">2. Add-Ons &amp; Notes</h2>
              <div className="mt-3 flex flex-wrap gap-2">
                {availableAddOns.length ? availableAddOns.map((addOn) => {
                  const selected = selectedAddOnIds.includes(addOn.add_on_id)
                  return (
                    <button
                      key={addOn.add_on_id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleAddOn(addOn.add_on_id)}
                      className={`inline-flex items-center gap-1 rounded-full border px-3 py-2 text-[10px] font-medium transition-colors sm:text-xs ${
                        selected
                          ? 'border-[#ed6a70] bg-[#fff0f0] text-[#c33e45]'
                          : 'border-[#e5e6eb] bg-white text-[#344054]'
                      }`}
                    >
                      {selected && <Check aria-hidden="true" size={12} />}
                      {addOn.name} (+{formatCurrency(addOn.price)})
                    </button>
                  )
                }) : (
                  <p className="text-xs text-[#667085]">No add-ons available right now.</p>
                )}
              </div>

              {showCardMessage && (
                <label htmlFor="gift-message" className="mt-3 block text-xs font-semibold">
                  Card Message (Optional)
                  <textarea
                    id="gift-message"
                    value={giftMessage}
                    onChange={(event) => setGiftMessage(event.target.value)}
                    maxLength={4000}
                    placeholder="Write your personal note for the recipient..."
                    rows={3}
                    className={`${inputClassName} mt-1.5 min-h-20 resize-y text-xs font-normal`}
                  />
                </label>
              )}

              <label htmlFor="special-instructions" className="mt-3 block text-xs font-semibold">
                Special Instructions (Optional)
                <textarea
                  id="special-instructions"
                  value={specialInstructions}
                  onChange={(event) => setSpecialInstructions(event.target.value)}
                  maxLength={1000}
                  placeholder="Ribbon color preference, delivery landmark, or other requests..."
                  rows={2}
                  className={`${inputClassName} mt-1.5 min-h-16 resize-y text-xs font-normal`}
                />
              </label>
            </section>

            <section className="rounded-2xl border border-[#e9e5e8] bg-white p-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.04)] sm:p-5">
              <h2 className="text-sm font-bold sm:text-base">3. Delivery or Pickup Details</h2>
              <div className="mt-3 flex rounded-full bg-[#fff3f3] p-1">
                {(['Delivery', 'Store Pickup'] as const).map((type) => (
                  <button
                    key={type}
                    type="button"
                    aria-pressed={fulfillmentType === type}
                    onClick={() => setFulfillmentType(type)}
                    className={`flex-1 rounded-full px-3 py-2 text-[10px] font-medium transition-colors sm:text-xs ${
                      fulfillmentType === type
                        ? 'bg-white text-[#c33e45] shadow-sm'
                        : 'text-[#344054]'
                    }`}
                  >
                    {type === 'Delivery' ? `Delivery (+${formatCurrency(shopSettings.deliveryFee)})` : 'Store Pickup (Free)'}
                  </button>
                ))}
              </div>

              <h3 className="mt-4 text-xs font-bold uppercase tracking-wide text-[#8a4550]">
                Buyer Details
              </h3>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold">
                  Full Name *
                  <input
                    required
                    autoComplete="name"
                    maxLength={300}
                    value={fullName}
                    onChange={(event) => setFullName(event.target.value)}
                    placeholder="First and last name"
                    className={`${inputClassName} mt-1.5 font-normal`}
                  />
                </label>
                <label className="block text-xs font-semibold">
                  Mobile Number *
                  <input
                    required
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel"
                    minLength={11}
                    maxLength={11}
                    pattern="09[0-9]{9}"
                    value={contactNumber}
                    onChange={(event) =>
                      setContactNumber(normalizePhilippineMobile(event.target.value))
                    }
                    placeholder="09XXXXXXXXX"
                    className={`${inputClassName} mt-1.5 font-normal`}
                  />
                </label>
              </div>

              <label className="mt-3 block text-xs font-semibold">
                Facebook Profile / Messenger Link (Optional)
                <input
                  type="url"
                  maxLength={255}
                  value={messengerAccount}
                  onChange={(event) => setMessengerAccount(event.target.value)}
                  placeholder="https://facebook.com/username"
                  className={`${inputClassName} mt-1.5 font-normal`}
                />
                <span className="mt-1 block text-[10px] font-normal leading-4 text-[#8b93a5]">
                  Optional — helps us send bouquet photos and delivery updates faster.
                </span>
              </label>

              <div className="mt-5 border-t border-[#f0dfe1] pt-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#8a4550]">
                    Recipient Details
                  </h3>
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[#344054]">
                    <input
                      type="checkbox"
                      checked={sameAsBuyer}
                      onChange={(event) => setSameAsBuyer(event.target.checked)}
                      className="h-4 w-4 accent-[#d64a50]"
                    />
                    Same as buyer
                  </label>
                </div>
                {!sameAsBuyer && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <label className="block text-xs font-semibold">
                      Recipient Name *
                      <input
                        required
                        autoComplete="off"
                        maxLength={300}
                        value={recipientName}
                        onChange={(event) => setRecipientName(event.target.value)}
                        placeholder="Recipient's full name"
                        className={`${inputClassName} mt-1.5 font-normal`}
                      />
                    </label>
                    <label className="block text-xs font-semibold">
                      Recipient Contact Number *
                      <input
                        required
                        type="tel"
                        inputMode="numeric"
                        autoComplete="off"
                        minLength={11}
                        maxLength={11}
                        pattern="09[0-9]{9}"
                        value={recipientContactNumber}
                        onChange={(event) =>
                          setRecipientContactNumber(normalizePhilippineMobile(event.target.value))
                        }
                        placeholder="09XXXXXXXXX"
                        className={`${inputClassName} mt-1.5 font-normal`}
                      />
                    </label>
                  </div>
                )}
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold">
                  Preferred Date *
                  <input
                    required
                    type="date"
                    min={minimumDate}
                    value={preferredDate}
                    onChange={(event) => setPreferredDate(event.target.value)}
                    className={`${inputClassName} mt-1.5 font-normal`}
                  />
                </label>
                <label className="block text-xs font-semibold">
                  Time Slot *
                  <input
                    required
                    type="time"
                    min={formatTimeInputBound(shopSettings.openHour)}
                    max={formatTimeInputBound(shopSettings.closeHour)}
                    value={preferredTime}
                    onChange={(event) => setPreferredTime(event.target.value)}
                    className={`${inputClassName} mt-1.5 font-normal`}
                  />
                </label>
              </div>
              <p className="mt-1.5 text-[10px] text-[#667085]">
                Operating hours: {formatHourRangeLabel(shopSettings.openHour)} – {formatHourRangeLabel(shopSettings.closeHour)} (PHT) · at least {shopSettings.minLeadTimeMinutes >= 60 && shopSettings.minLeadTimeMinutes % 60 === 0 ? `${shopSettings.minLeadTimeMinutes / 60} hours` : `${shopSettings.minLeadTimeMinutes} minutes`} notice.
              </p>

              {fulfillmentType === 'Delivery' && (
                <label className="mt-3 block text-xs font-semibold">
                  Delivery Address *
                  <input
                    required
                    maxLength={250}
                    autoComplete="street-address"
                    value={deliveryAddress}
                    onChange={(event) => setDeliveryAddress(event.target.value)}
                    placeholder="Pala-o, Iligan City"
                    className={`${inputClassName} mt-1.5 font-normal`}
                  />
                </label>
              )}
            </section>
          </div>

          <section className="rounded-2xl border border-[#e9e5e8] bg-white p-3.5 shadow-[0_2px_8px_rgba(54,36,36,0.04)] sm:p-5 lg:sticky lg:top-6">
            <h2 className="text-sm font-bold sm:text-base">4. Order Summary &amp; Payment</h2>
            <div className="mt-3 space-y-2 text-xs">
              {selectedProducts.map(({ product, quantity }) => (
                <div key={product.product_id} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{quantity}x {product.product_name}</span>
                  <span className="shrink-0">{formatCurrency(
                    pricing.items.find((item) => item.product_id === product.product_id)?.amount ?? 0,
                  )}</span>
                </div>
              ))}
              {pricing.charges.map((charge) => (
                <div key={charge.label} className="flex justify-between gap-3">
                  <span>{charge.label}</span>
                  <span>+{formatCurrency(charge.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between gap-3 border-t border-[#e8e8eb] pt-3 text-sm font-bold">
                <span>Total Amount</span>
                <span>{formatCurrency(pricing.total)}</span>
              </div>
            </div>

            <div className="mt-3 rounded-xl bg-[#fff3f3] p-3">
              <span className="inline-flex rounded-full bg-[#fff0c7] px-2 py-1 text-[9px] font-medium text-[#9a6500]">
                Pending Payment
              </span>
              <p className="mt-2 text-xs font-semibold">
                GCash: {shopSettings.gcashNumber} · {shopSettings.gcashAccountName}
              </p>
              <p className="mt-1 text-[10px] leading-4 text-[#667085]">
                After placing your order, send payment to this number and attach your GCash receipt
                screenshot on the next screen (or via Messenger) within 24 hours.
              </p>
            </div>

            {submitError && (
              <p role="alert" className="mt-3 rounded-xl bg-[#fff1f1] px-3 py-2 text-xs text-[#b42318]">
                {submitError}
              </p>
            )}
            {productError && !products.length && (
              <p className="mt-3 text-xs text-[#b42318]">{productError}</p>
            )}
            <button
              type="submit"
              disabled={isSubmitting || isLoadingProducts || !products.length || !selectedProducts.length || hasStockShortage}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-[#d64a50] px-4 py-3 text-xs font-semibold text-white transition-colors hover:bg-[#bd3f45] disabled:cursor-not-allowed disabled:opacity-55 sm:min-h-12 sm:text-sm"
            >
              {isSubmitting ? 'Placing order…' : `Place Order · ${formatCurrency(pricing.total)}`}
              {!isSubmitting && <Flower2 aria-hidden="true" size={15} />}
            </button>
          </section>
        </div>
      </form>

      {isCatalogOpen && (
        <div
          className="fixed inset-0 z-30 flex items-end justify-center bg-[#32191d]/45 sm:items-center sm:px-5 sm:py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setIsCatalogOpen(false)
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="catalog-title"
            className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-[24px] bg-[#fff9f9] shadow-[0_20px_70px_rgba(49,20,25,0.25)] sm:max-h-[min(85dvh,760px)] sm:rounded-[24px]"
          >
            <header className="flex items-center justify-between gap-3 border-b border-[#eadfe1] bg-white px-4 py-4 sm:px-6">
              <div>
                <h2 id="catalog-title" className="text-base font-bold text-[#19253a]">
                  All Bouquets
                </h2>
                <p className="mt-1 text-xs text-[#667085]">
                  Browse the catalog and choose one or more bouquets.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void refreshCatalog()}
                  disabled={isLoadingProducts || isRefreshingProducts}
                  aria-label="Refresh bouquets"
                  className="inline-flex h-9 items-center gap-1 rounded-full border border-[#eadfe1] bg-white px-3 text-xs font-medium text-[#344054] hover:bg-[#fff3f3] disabled:opacity-50"
                >
                  <RefreshCw
                    size={13}
                    aria-hidden="true"
                    className={isRefreshingProducts ? 'animate-spin' : ''}
                  />
                  <span>
                    {isRefreshingProducts
                      ? 'Refreshing…'
                      : refreshFeedback || 'Refresh'}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label="Close bouquet catalog"
                  onClick={() => setIsCatalogOpen(false)}
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#fff3f3] text-lg text-[#c33e45] hover:bg-[#ffe7e8]"
                >
                  ×
                </button>
              </div>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-6">
              <div className="flex h-10 items-center gap-2 rounded-xl border border-[#e4e6ec] bg-white px-3 text-[#8b93a5] focus-within:border-[#d64a50] focus-within:ring-2 focus-within:ring-[#f7dadd]">
                <Search aria-hidden="true" size={15} />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value)
                    setVisibleCatalogLimit(CATALOG_PAGE_SIZE)
                  }}
                  placeholder="Search bouquets by name, type, or flower..."
                  className="min-w-0 flex-1 bg-transparent text-xs text-[#19253a] outline-none placeholder:text-[#8b93a5] [&::-webkit-search-cancel-button]:hidden"
                  aria-label="Search bouquets"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Clear bouquet search"
                    onClick={() => {
                      setSearch('')
                      setVisibleCatalogLimit(CATALOG_PAGE_SIZE)
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-[11px] text-[#667085] hover:bg-[#fff3f3]"
                  >
                    ✕
                  </button>
                )}
              </div>

              <div
                aria-label="Filter bouquets"
                className="mt-3 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {[
                  { value: 'In Stock', label: `In Stock (${inStockCount})` },
                  { value: 'All', label: `All (${sortedProducts.length})` },
                  ...productTypes.map((type) => ({
                    value: type,
                    label: `${type} (${typeCounts.get(type) ?? 0})`,
                  })),
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={recipeFilter === option.value}
                    onClick={() => {
                      setRecipeFilter(option.value)
                      setVisibleCatalogLimit(CATALOG_PAGE_SIZE)
                    }}
                    className={`shrink-0 rounded-full border px-2.5 py-1.5 text-[10px] font-medium transition-colors sm:text-xs ${
                      recipeFilter === option.value
                        ? 'border-[#d64a50] bg-[#d64a50] text-white'
                        : 'border-[#e5e6eb] bg-white text-[#344054] hover:border-[#d64a50]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {!isLoadingProducts && sortedProducts.length > 0 && (
                <p className="mt-2 text-[11px] text-[#667085]">
                  {visibleProducts.length === 0
                    ? 'No bouquets match your current filter.'
                    : `Showing ${displayedCatalogProducts.length} of ${visibleProducts.length} matching ${visibleProducts.length === 1 ? 'bouquet' : 'bouquets'}`}
                </p>
              )}

              {productError && (
                <p role="alert" className="mt-3 rounded-xl bg-[#fff2f2] p-3 text-xs text-[#b42318]">
                  {productError}
                </p>
              )}
              {isLoadingProducts ? (
                <p className="py-10 text-center text-xs text-[#667085]">Loading bouquets…</p>
              ) : displayedCatalogProducts.length ? (
                <div className="mt-3 space-y-2">
                  {displayedCatalogProducts.map((product) => {
                    const selectedQty = quantities[product.product_id] ?? 0
                    const additionalCanMake = getPublicAdditionalCanMake(
                      product,
                      committedInventory,
                      selectedQty,
                    )
                    return (
                      <ProductCard
                        key={product.product_id}
                        product={product}
                        quantity={selectedQty}
                        additionalCanMake={additionalCanMake}
                        expanded={Boolean(expandedProductIds[product.product_id])}
                        onToggle={() => setExpandedProductIds((current) => ({
                          ...current,
                          [product.product_id]: !current[product.product_id],
                        }))}
                        onQuantityChange={(nextQuantity) => updateQuantity(product.product_id, nextQuantity)}
                      />
                    )
                  })}
                  {visibleProducts.length > visibleCatalogLimit && (
                    <button
                      type="button"
                      onClick={() => setVisibleCatalogLimit((limit) => limit + CATALOG_PAGE_SIZE)}
                      className="w-full rounded-xl border border-[#eadfe1] bg-white py-2.5 text-xs font-semibold text-[#c33e45] transition-colors hover:bg-[#fff3f3]"
                    >
                      Show more ({visibleProducts.length - visibleCatalogLimit} remaining)
                    </button>
                  )}
                </div>
              ) : (
                <p className="py-10 text-center text-xs text-[#667085]">
                  No bouquets match this search.
                </p>
              )}
            </div>

            <footer className="sticky bottom-0 border-t border-[#eadfe1] bg-white px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:px-6">
              <button
                type="button"
                onClick={() => setIsCatalogOpen(false)}
                className="min-h-11 w-full rounded-full bg-[#d64a50] px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#bd3f45]"
              >
                Done · {totalSelectedCount} Selected
              </button>
            </footer>
          </section>
        </div>
      )}
    </main>
  )
}

function ProductCard({
  product,
  quantity,
  additionalCanMake,
  expanded,
  onToggle,
  onQuantityChange,
}: {
  product: PublicOrderProduct
  quantity: number
  additionalCanMake: number
  expanded: boolean
  onToggle: () => void
  onQuantityChange: (quantity: number) => void
}) {
  const isBaseOutOfStock = product.can_make === 0
  const isBlockedBySelection = !isBaseOutOfStock && quantity === 0 && additionalCanMake <= 0
  const isDisabled = isBaseOutOfStock || isBlockedBySelection

  return (
    <article
      onClick={onToggle}
      className={`cursor-pointer rounded-xl border p-2.5 text-left transition-colors sm:p-3 ${
        quantity > 0
          ? 'border-[#d64a50] bg-[#fff8f8]'
          : isDisabled
            ? 'border-[#e8eaef] bg-[#f8f9fa] opacity-75'
            : 'border-[#e8eaef] bg-white'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <RecipeThumbnail
          imageUrl={product.image_url}
          name={product.product_name}
          caption={formatCurrency(product.selling_price)}
          className="h-14 w-14 sm:h-16 sm:w-16"
          expandable
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <h3 className="text-xs font-semibold sm:text-sm">{product.product_name}</h3>
              <p className="mt-1 text-[10px] leading-4 text-[#667085] sm:text-xs">
                {product.materials.length ? product.materials.map((material) => (
                  `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(material.quantity_required)}x ${material.item_name}`
                )).join(', ') : 'No ingredients configured'}
              </p>
            </div>
            <span className="shrink-0 text-[11px] font-semibold sm:text-xs">
              {formatCurrency(product.selling_price)}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {quantity > 0 ? (
              <span className="inline-flex rounded-full bg-[#c33e45] px-2 py-0.5 text-[9px] font-semibold text-white">
                In order · {quantity}
              </span>
            ) : isBaseOutOfStock ? (
              <span className="inline-flex rounded-full bg-[#fee2e2] px-2 py-0.5 text-[9px] font-medium text-[#b42318]">
                Out of stock
              </span>
            ) : isBlockedBySelection ? (
              <span className="inline-flex rounded-full bg-[#fff1c2] px-2 py-0.5 text-[9px] font-medium text-[#b45309]">
                Stock used by selection
              </span>
            ) : product.can_make !== null ? (
              <span className="inline-flex rounded-full bg-[#def8e8] px-2 py-0.5 text-[9px] font-medium text-[#16803c]">
                {additionalCanMake <= 5 ? `Only ${additionalCanMake} left` : 'Available'}
              </span>
            ) : (
              <span className="inline-flex rounded-full bg-[#def8e8] px-2 py-0.5 text-[9px] font-medium text-[#16803c]">
                Available to order
              </span>
            )}
            <button
              type="button"
              aria-expanded={expanded}
              onClick={(event) => {
                event.stopPropagation()
                onToggle()
              }}
              className="text-[10px] font-medium text-[#c33e45] hover:underline"
            >
              {expanded ? 'Hide details' : 'View details'}
            </button>
          </div>
        </div>
      </div>

      {expanded && (
        <div className="mt-2 rounded-lg bg-[#fff3f3] px-3 py-2 text-[10px] leading-4 text-[#667085] sm:text-xs">
          <p><span className="font-semibold text-[#344054]">Category:</span> {product.product_type}</p>
          {product.product_desc && <p>{product.product_desc}</p>}
        </div>
      )}

      <div className="mt-2 flex items-center justify-end gap-3">
        {quantity > 0 ? (
          <div className="ml-auto flex h-8 items-center rounded-full border border-[#f0d7d9] bg-white">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                onQuantityChange(quantity - 1)
              }}
              aria-label={`Remove one ${product.product_name}`}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#d64a50] hover:bg-[#fff1f1]"
            >
              <Minus aria-hidden="true" size={13} />
            </button>
            <span className="min-w-5 text-center text-xs font-medium">{quantity}</span>
            <button
              type="button"
              disabled={additionalCanMake <= 0}
              onClick={(event) => {
                event.stopPropagation()
                onQuantityChange(quantity + 1)
              }}
              aria-label={`Add one ${product.product_name}`}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#d64a50] hover:bg-[#fff1f1] disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus aria-hidden="true" size={13} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={isDisabled}
            onClick={(event) => {
              event.stopPropagation()
              onQuantityChange(1)
            }}
            className="ml-auto rounded-full bg-[#fff3f3] px-3 py-1.5 text-[10px] font-semibold text-[#d64a50] hover:bg-[#ffe7e8] disabled:cursor-not-allowed disabled:bg-[#f2f4f7] disabled:text-[#98a2b3]"
          >
            {isBaseOutOfStock ? 'Out of stock' : isBlockedBySelection ? 'Unavailable' : '+ Add'}
          </button>
        )}
      </div>
    </article>
  )
}

export default PublicOrderPage
