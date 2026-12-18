import { Minus, Plus, RefreshCw, Search, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router-dom'
import RecipeThumbnail from '../components/RecipeThumbnail'
import SearchActionBar from '../components/SearchActionBar'
import {
  CATALOG_UPDATED_EVENT,
  DEMO_STATE_STORAGE_KEY,
  createOrder,
  getAddOns,
  getOrders,
  getRecipes,
  type AddOnItem,
  type NewOrderPaymentStatus,
  type PendingOrderResult,
  type OrderRecord,
  type RecipeRecord,
} from '../services/flowerShopService'
import {
  formatPhilippineDateKey,
  getReadableItemDetails,
  parseOrderNotes,
} from '../utils/orderPresentation'
import { calculateOrderPricing } from '../utils/orderPricing'
import {
  aggregateSelectedMaterials,
  getAdditionalCanMake,
  getCommittedInventoryMap,
  getMaxQuantityForRecipe,
  sortRecipesForOrderPicker,
} from '../utils/recipeStock'

type OrderTab = 'today' | 'upcoming' | 'completed' | 'all'
type StatusFilter = 'All' | 'Ready' | 'Confirmed' | 'Pending' | 'Rejected'

const statusFilters: StatusFilter[] = ['All', 'Ready', 'Confirmed', 'Pending', 'Rejected']

function getInitialOrderTab(value: string | null): OrderTab {
  return value === 'today' || value === 'upcoming' || value === 'completed' || value === 'all'
    ? value
    : 'today'
}

function getInitialStatusFilter(value: string | null): StatusFilter {
  return statusFilters.find((filter) => filter.toLowerCase() === value?.trim().toLowerCase())
    ?? 'All'
}

function isFutureScheduledDate(date: Date): boolean {
  return Number.isFinite(date.getTime()) && date.getTime() > Date.now()
}

function parsePhilippineDate(value: string): Date {
  const cleaned = value.replace(/\s*\(?PHT\)?\s*$/i, '').trim()
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(cleaned)
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(cleaned)
    ? `${cleaned}T00:00:00`
    : cleaned.includes('T') ? cleaned : cleaned.replace(' ', 'T')
  return new Date(hasTimezone ? normalized : `${normalized}+08:00`)
}

function getScheduledDate(record: OrderRecord): Date {
  if (record.fulfillment?.fulfillment_date) {
    return parsePhilippineDate(record.fulfillment.fulfillment_date)
  }
  const scheduledAt = parseOrderNotes(record).scheduledAt
  if (scheduledAt) {
    const parsedSchedule = parsePhilippineDate(scheduledAt)
    if (Number.isFinite(parsedSchedule.getTime())) return parsedSchedule
  }
  return parsePhilippineDate(record.order.order_date)
}

function isSameDay(first: Date, second: Date): boolean {
  return formatPhilippineDateKey(first) === formatPhilippineDateKey(second)
}

function normalizedStatus(status: string): string {
  return status.trim().toLowerCase()
}

function isFulfilled(status: string): boolean {
  return ['delivered', 'completed', 'picked up'].includes(normalizedStatus(status))
}

function isFinal(status: string): boolean {
  return isFulfilled(status) || normalizedStatus(status) === 'rejected'
}

function isRejected(status: string): boolean {
  return normalizedStatus(status) === 'rejected'
}

function formatOrderDate(date: Date, currentDateKey: string): string {
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Manila',
  }
  if (formatPhilippineDateKey(date).slice(0, 4) !== currentDateKey.slice(0, 4)) {
    options.year = 'numeric'
  }
  return new Intl.DateTimeFormat('en-US', options).format(date)
}

function formatTime(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  }).format(date)
}

function statusMatches(status: string, filter: StatusFilter): boolean {
  if (filter === 'All') return !isRejected(status)
  if (filter === 'Rejected') return isRejected(status)
  if (filter === 'Pending') return normalizedStatus(status) === 'pending payment'
  return normalizedStatus(status) === filter.toLowerCase()
}

function formatCurrency(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`
}

function toLocalDateTimeInput(value: Date): string {
  const localDate = new Date(value.getTime() - value.getTimezoneOffset() * 60_000)
  return localDate.toISOString().slice(0, 16)
}

interface AddOrderModalProps {
  onClose: () => void
  onCreated: (scheduledAt: Date, result: PendingOrderResult) => Promise<void>
}

const RECIPE_PAGE_SIZE = 12

function formatRecipeAmount(amount: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount)
}

function AddOrderModal({ onClose, onCreated }: AddOrderModalProps) {
  const [recipes, setRecipes] = useState<RecipeRecord[]>([])
  const [availableAddOns, setAvailableAddOns] = useState<AddOnItem[]>([])
  const [selectedAddOnIds, setSelectedAddOnIds] = useState<number[]>([])
  const [selectedQuantities, setSelectedQuantities] = useState<Record<number, number>>({})
  const [recipeSearch, setRecipeSearch] = useState('')
  const [recipeFilter, setRecipeFilter] = useState('In Stock')
  const [visibleRecipeLimit, setVisibleRecipeLimit] = useState(RECIPE_PAGE_SIZE)
  const hasInitializedFilterRef = useRef(false)
  const hasInitializedAddOnsRef = useRef(false)
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [messengerAccount, setMessengerAccount] = useState('')
  const [sameAsBuyer, setSameAsBuyer] = useState(true)
  const [recipientName, setRecipientName] = useState('')
  const [recipientPhone, setRecipientPhone] = useState('')
  const [deliveryAddress, setDeliveryAddress] = useState('')
  const [fulfillmentType, setFulfillmentType] = useState<'Delivery' | 'Pick-up'>('Delivery')
  const [cardMessage, setCardMessage] = useState('')
  const [fulfillmentDate, setFulfillmentDate] = useState(() => {
    const defaultDate = new Date()
    defaultDate.setHours(defaultDate.getHours() + 1, 0, 0, 0)
    return toLocalDateTimeInput(defaultDate)
  })
  const [minimumFulfillmentDate] = useState(() => toLocalDateTimeInput(new Date()))
  const [notes, setNotes] = useState('')
  const [paymentStatus, setPaymentStatus] = useState<NewOrderPaymentStatus>('Pending Verification')
  const [paymentMethod, setPaymentMethod] = useState('GCash')
  const [isLoadingProducts, setIsLoadingProducts] = useState(true)
  const [isRefreshingProducts, setIsRefreshingProducts] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [productError, setProductError] = useState('')
  const [formError, setFormError] = useState('')

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !isSubmitting) onClose()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isSubmitting, onClose])

  const applyLoadedCatalog = useCallback((loadedRecipes: RecipeRecord[], loadedAddOns: AddOnItem[]) => {
    setRecipes(loadedRecipes)
    setAvailableAddOns(loadedAddOns)
    setProductError('')
    const activeIds = new Set(loadedRecipes.map((recipe) => recipe.product.product_id))
    setSelectedQuantities((current) => {
      const next: Record<number, number> = {}
      for (const [rawId, qty] of Object.entries(current)) {
        const id = Number(rawId)
        if (activeIds.has(id) && qty > 0) next[id] = qty
      }
      return next
    })
    const activeAddOnIds = new Set(loadedAddOns.map((addOn) => addOn.add_on_id))
    if (!hasInitializedAddOnsRef.current) {
      hasInitializedAddOnsRef.current = true
      const defaultCard = loadedAddOns.find((addOn) => /greeting card/i.test(addOn.name))
      setSelectedAddOnIds(defaultCard ? [defaultCard.add_on_id] : [])
    } else {
      setSelectedAddOnIds((current) => current.filter((id) => activeAddOnIds.has(id)))
    }
    if (!hasInitializedFilterRef.current) {
      hasInitializedFilterRef.current = true
      const hasAnyInStock = loadedRecipes.some(
        (recipe) => recipe.can_make > 0 && recipe.materials.length > 0,
      )
      setRecipeFilter(hasAnyInStock ? 'In Stock' : 'All')
    }
  }, [])

  const loadRecipes = useCallback(() => {
    void Promise.all([getRecipes(), getAddOns()])
      .then(([loadedRecipes, loadedAddOns]) => {
        applyLoadedCatalog(loadedRecipes, loadedAddOns)
      })
      .catch((loadError: unknown) => {
        setProductError(
          loadError instanceof Error ? loadError.message : 'Could not load products.',
        )
      })
      .finally(() => {
        setIsLoadingProducts(false)
        setIsRefreshingProducts(false)
      })
  }, [applyLoadedCatalog])

  useEffect(() => {
    let active = true
    const fetchAndApply = () => {
      void Promise.all([getRecipes(), getAddOns()])
        .then(([loadedRecipes, loadedAddOns]) => {
          if (active) applyLoadedCatalog(loadedRecipes, loadedAddOns)
        })
        .catch((loadError: unknown) => {
          if (active) {
            setProductError(
              loadError instanceof Error ? loadError.message : 'Could not load products.',
            )
          }
        })
        .finally(() => {
          if (active) {
            setIsLoadingProducts(false)
            setIsRefreshingProducts(false)
          }
        })
    }
    const handleStorage = (event: StorageEvent) => {
      if (event.key === CATALOG_UPDATED_EVENT) fetchAndApply()
    }

    fetchAndApply()
    window.addEventListener(CATALOG_UPDATED_EVENT, fetchAndApply)
    window.addEventListener('focus', fetchAndApply)
    window.addEventListener('storage', handleStorage)

    return () => {
      active = false
      window.removeEventListener(CATALOG_UPDATED_EVENT, fetchAndApply)
      window.removeEventListener('focus', fetchAndApply)
      window.removeEventListener('storage', handleStorage)
    }
  }, [applyLoadedCatalog])

  const sortedRecipes = useMemo(() => sortRecipesForOrderPicker(recipes), [recipes])
  const productTypes = useMemo(() => (
    [...new Set(recipes.map((recipe) => recipe.product.product_type.trim()).filter(Boolean))]
      .sort((first, second) => first.localeCompare(second))
  ), [recipes])
  const inStockCount = useMemo(
    () => recipes.filter((recipe) => recipe.can_make > 0 && recipe.materials.length > 0).length,
    [recipes],
  )
  const typeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const recipe of recipes) {
      const type = recipe.product.product_type.trim()
      if (type) counts.set(type, (counts.get(type) ?? 0) + 1)
    }
    return counts
  }, [recipes])
  const selectedItems = useMemo(
    () => sortedRecipes
      .filter((recipe) => (selectedQuantities[recipe.product.product_id] ?? 0) > 0)
      .map((recipe) => ({
        recipe,
        quantity: selectedQuantities[recipe.product.product_id],
      })),
    [selectedQuantities, sortedRecipes],
  )
  const totalSelectedCount = useMemo(
    () => selectedItems.reduce((sum, item) => sum + item.quantity, 0),
    [selectedItems],
  )
  const committedInventory = useMemo(
    () => getCommittedInventoryMap(recipes, selectedQuantities),
    [recipes, selectedQuantities],
  )
  const aggregatedMaterials = useMemo(
    () => aggregateSelectedMaterials(selectedItems),
    [selectedItems],
  )
  const hasStockShortage = aggregatedMaterials.some((material) => material.shortage > 0)
  const hasAvailableRecipes = inStockCount > 0

  const filteredRecipes = useMemo(() => {
    const normalizedSearch = recipeSearch.trim().toLowerCase()
    return sortedRecipes.filter((recipe) => {
      const isInStock = recipe.can_make > 0 && recipe.materials.length > 0
      const matchesFilter = recipeFilter === 'All'
        || (recipeFilter === 'In Stock' && isInStock)
        || recipe.product.product_type.trim() === recipeFilter
      if (!matchesFilter) return false
      if (!normalizedSearch) return true
      const searchable = [
        recipe.product.product_name,
        recipe.product.product_type,
        recipe.product.product_desc,
        ...recipe.materials.map((material) => material.item_name),
      ].join(' ').toLowerCase()
      return searchable.includes(normalizedSearch)
    })
  }, [recipeFilter, recipeSearch, sortedRecipes])

  const displayedRecipes = useMemo(
    () => filteredRecipes.slice(0, visibleRecipeLimit),
    [filteredRecipes, visibleRecipeLimit],
  )

  function updateRecipeQuantity(recipe: RecipeRecord, nextQuantity: number): void {
    const productId = recipe.product.product_id
    setSelectedQuantities((current) => {
      if (!Number.isFinite(nextQuantity) || nextQuantity <= 0) {
        if (!(productId in current)) return current
        const next = { ...current }
        delete next[productId]
        return next
      }
      const maxAllowed = getMaxQuantityForRecipe(recipe, recipes, current)
      const clamped = Math.min(Math.floor(nextQuantity), maxAllowed)
      if (clamped <= 0) {
        if (!(productId in current)) return current
        const next = { ...current }
        delete next[productId]
        return next
      }
      return { ...current, [productId]: clamped }
    })
  }

  const selectedAddOns = useMemo(() => {
    const selectedSet = new Set(selectedAddOnIds)
    return availableAddOns.filter((addOn) => selectedSet.has(addOn.add_on_id))
  }, [availableAddOns, selectedAddOnIds])
  const showCardMessage = selectedAddOns.some((addOn) => /card|note/i.test(addOn.name))
  const addOnInputs = selectedAddOns.map((addOn) => ({
    label: addOn.name,
    amount: addOn.price,
  }))
  const pricing = calculateOrderPricing(
    selectedItems.map(({ recipe, quantity }) => ({
      product_id: recipe.product.product_id,
      product_name: recipe.product.product_name,
      selling_price: recipe.product.selling_price,
      quantity,
    })),
    { addOns: addOnInputs, fulfillmentType },
  )

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setFormError('')

    if (selectedItems.length === 0) {
      setFormError('Choose at least one in-stock bouquet or flower for this order.')
      return
    }
    if (hasStockShortage) {
      setFormError('Selected flowers exceed available stock. Adjust quantities or restock first.')
      return
    }
    if (!/^09\d{9}$/.test(customerPhone)) {
      setFormError('Enter a valid 11-digit mobile number starting with 09.')
      return
    }
    if (!sameAsBuyer && !/^09\d{9}$/.test(recipientPhone)) {
      setFormError('Enter a valid 11-digit recipient contact number starting with 09.')
      return
    }

    const scheduledAt = new Date(fulfillmentDate)
    if (!isFutureScheduledDate(scheduledAt)) {
      setFormError('Choose a future delivery or pickup date and time.')
      return
    }

    setIsSubmitting(true)
    try {
      const result = await createOrder({
        customer_name: customerName,
        customer_phone: customerPhone,
        messenger_account: messengerAccount,
        recipient_name: sameAsBuyer ? null : recipientName,
        recipient_phone: sameAsBuyer ? null : recipientPhone,
        items: selectedItems.map(({ recipe, quantity }) => ({
          product_id: recipe.product.product_id,
          quantity,
        })),
        add_ons: addOnInputs,
        gift_message: showCardMessage ? cardMessage : '',
        fulfillment_type: fulfillmentType,
        fulfillment_date: scheduledAt.toISOString(),
        delivery_address: fulfillmentType === 'Delivery' ? deliveryAddress : null,
        customization_notes: notes,
        payment_status: paymentStatus,
        payment_method: paymentMethod,
      })
      await onCreated(scheduledAt, result)
    } catch (submitError: unknown) {
      setFormError(
        submitError instanceof Error ? submitError.message : 'Could not create the order.',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-20 flex items-center justify-center overflow-y-auto bg-[#10231c]/45 px-4 py-6"
      onMouseDown={(event) => {
        if (!isSubmitting && event.target === event.currentTarget) onClose()
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-order-title"
        className="max-h-[calc(100dvh-3rem)] w-full max-w-[440px] overflow-y-auto rounded-[24px] border border-white/70 bg-[#fbfdfc] p-5 text-[#17392d] shadow-[0_24px_70px_rgba(12,43,30,0.24)] sm:max-w-[640px] sm:p-6"
      >
        <div className="mb-5 flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-semibold uppercase tracking-[0.17em] text-[#638071]">
              New customer order
            </p>
            <h2
              id="add-order-title"
              className="mt-1 font-serif text-[24px] font-semibold text-[#0c2b1e]"
            >
              Add Order
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close add order"
            className="rounded-full px-3 py-1.5 text-xs font-medium text-[#61756b] hover:bg-[#eaf4ee] disabled:opacity-50"
          >
            Close
          </button>
        </div>

        <form className="space-y-3.5" onSubmit={handleSubmit}>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-[#29483b]">
              Buyer name
              <input
                type="text"
                autoComplete="name"
                required
                maxLength={300}
                value={customerName}
                onChange={(event) => setCustomerName(event.target.value)}
                placeholder="First and last name"
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              />
            </label>
            <label className="block text-xs font-semibold text-[#29483b]">
              Mobile number
              <input
                type="tel"
                inputMode="numeric"
                autoComplete="tel"
                required
                minLength={11}
                maxLength={11}
                pattern="09[0-9]{9}"
                value={customerPhone}
                onChange={(event) =>
                  setCustomerPhone(event.target.value.replace(/\D/g, '').slice(0, 11))
                }
                placeholder="09XXXXXXXXX"
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              />
            </label>
          </div>

          <label className="block text-xs font-semibold text-[#29483b]">
            Facebook Profile / Messenger Link (Optional)
            <input
              type="url"
              maxLength={255}
              value={messengerAccount}
              onChange={(event) => setMessengerAccount(event.target.value)}
              placeholder="https://facebook.com/username"
              className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
            />
          </label>

          <div className="rounded-[14px] border border-[#e1ebe5] bg-white p-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-xs font-semibold text-[#29483b]">Recipient details</p>
              <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-[#52625d]">
                <input
                  type="checkbox"
                  checked={sameAsBuyer}
                  onChange={(event) => setSameAsBuyer(event.target.checked)}
                  className="h-4 w-4 accent-[#123a2a]"
                />
                Recipient is the same as buyer
              </label>
            </div>
            {!sameAsBuyer && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block text-xs font-semibold text-[#29483b]">
                  Recipient name
                  <input
                    type="text"
                    required
                    maxLength={300}
                    value={recipientName}
                    onChange={(event) => setRecipientName(event.target.value)}
                    placeholder="Recipient's full name"
                    className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
                  />
                </label>
                <label className="block text-xs font-semibold text-[#29483b]">
                  Recipient contact
                  <input
                    type="tel"
                    inputMode="numeric"
                    required
                    minLength={11}
                    maxLength={11}
                    pattern="09[0-9]{9}"
                    value={recipientPhone}
                    onChange={(event) =>
                      setRecipientPhone(event.target.value.replace(/\D/g, '').slice(0, 11))
                    }
                    placeholder="09XXXXXXXXX"
                    className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
                  />
                </label>
              </div>
            )}
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="text-xs font-semibold text-[#29483b]">Flowers / bouquets</p>
                <p className="text-[11px] text-[#61756b]">
                  Select one or more recipes. Availability adjusts live across shared stems.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsRefreshingProducts(true)
                  loadRecipes()
                }}
                disabled={isLoadingProducts || isRefreshingProducts}
                aria-label="Refresh recipes"
                title="Refresh available recipes"
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[#dce8e2] bg-white px-2.5 py-1 text-[11px] font-medium text-[#29483b] transition-colors hover:bg-[#eaf4ee] disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  aria-hidden="true"
                  className={isRefreshingProducts ? 'animate-spin' : ''}
                />
                <span>Refresh</span>
              </button>
            </div>

            {selectedItems.length > 0 && (
              <div className="rounded-[14px] border border-[#b7d3c3] bg-[#eaf6ef] p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-[#123a2a]">
                    Selected ({selectedItems.length} {selectedItems.length === 1 ? 'recipe' : 'recipes'} · {totalSelectedCount} pcs)
                  </p>
                  <button
                    type="button"
                    onClick={() => setSelectedQuantities({})}
                    className="text-[11px] font-medium text-[#61756b] underline hover:text-[#123a2a]"
                  >
                    Clear all
                  </button>
                </div>
                <div className="mt-2 space-y-2">
                  {selectedItems.map(({ recipe, quantity }) => {
                    const maxAllowed = getMaxQuantityForRecipe(recipe, recipes, selectedQuantities)
                    const lineTotal = Math.round(recipe.product.selling_price * 100) * quantity / 100
                    return (
                      <div
                        key={recipe.product.product_id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#d4e9dc] bg-white px-2.5 py-2"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-2.5">
                          <RecipeThumbnail
                            imageUrl={recipe.product.image_url}
                            name={recipe.product.product_name}
                            caption={formatCurrency(recipe.product.selling_price)}
                            className="size-10"
                            expandable
                          />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-[#17392d]">
                              {recipe.product.product_name}
                            </p>
                            <p className="text-[11px] text-[#61756b]">
                              {formatCurrency(recipe.product.selling_price)} each · {formatCurrency(lineTotal)}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <div className="inline-flex h-8 items-center overflow-hidden rounded-full border border-[#dce8e2] bg-[#fbfdfc]">
                            <button
                              type="button"
                              aria-label={`Decrease ${recipe.product.product_name} quantity`}
                              onClick={() => updateRecipeQuantity(recipe, quantity - 1)}
                              className="flex h-full w-7 items-center justify-center text-[#17392d] hover:bg-[#eaf4ee]"
                            >
                              <Minus size={12} aria-hidden="true" />
                            </button>
                            <input
                              type="number"
                              min={1}
                              max={Math.max(1, maxAllowed)}
                              step={1}
                              aria-label={`${recipe.product.product_name} quantity`}
                              value={quantity}
                              onChange={(event) => {
                                const parsed = Number(event.target.value)
                                if (Number.isFinite(parsed) && parsed >= 1) {
                                  updateRecipeQuantity(recipe, parsed)
                                }
                              }}
                              className="w-10 bg-transparent text-center text-xs font-semibold text-[#17392d] outline-none"
                            />
                            <button
                              type="button"
                              aria-label={`Increase ${recipe.product.product_name} quantity`}
                              disabled={quantity >= maxAllowed}
                              onClick={() => updateRecipeQuantity(recipe, quantity + 1)}
                              className="flex h-full w-7 items-center justify-center text-[#17392d] hover:bg-[#eaf4ee] disabled:opacity-40"
                            >
                              <Plus size={12} aria-hidden="true" />
                            </button>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove ${recipe.product.product_name}`}
                            onClick={() => updateRecipeQuantity(recipe, 0)}
                            className="flex h-7 w-7 items-center justify-center rounded-full text-[#61756b] hover:bg-[#fff0f1] hover:text-[#b42318]"
                          >
                            <X size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}

            <div className="rounded-[14px] border border-[#dce8e2] bg-white p-3">
              <div className="flex h-10 items-center gap-2 rounded-xl border border-[#dce8e2] bg-[#fbfdfc] px-3 focus-within:border-[#78a98e] focus-within:ring-2 focus-within:ring-[#d9f3e3]">
                <Search size={14} aria-hidden="true" className="shrink-0 text-[#61756b]" />
                <input
                  type="search"
                  aria-label="Search bouquets or flowers"
                  placeholder="Search recipes by name, type, or flower..."
                  value={recipeSearch}
                  onChange={(event) => {
                    setRecipeSearch(event.target.value)
                    setVisibleRecipeLimit(RECIPE_PAGE_SIZE)
                  }}
                  className="min-w-0 flex-1 bg-transparent text-xs text-[#17392d] outline-none placeholder:text-[#8b9b92] [&::-webkit-search-cancel-button]:hidden"
                />
                {recipeSearch && (
                  <button
                    type="button"
                    aria-label="Clear recipe search"
                    onClick={() => {
                      setRecipeSearch('')
                      setVisibleRecipeLimit(RECIPE_PAGE_SIZE)
                    }}
                    className="flex h-5 w-5 items-center justify-center rounded-full text-[11px] text-[#61756b] hover:bg-[#eaf4ee]"
                  >
                    ✕
                  </button>
                )}
              </div>

              <div
                aria-label="Filter recipes"
                className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {[
                  { value: 'In Stock', label: `In Stock (${inStockCount})` },
                  { value: 'All', label: `All (${recipes.length})` },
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
                      setVisibleRecipeLimit(RECIPE_PAGE_SIZE)
                    }}
                    className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      recipeFilter === option.value
                        ? 'border-[#123a2a] bg-[#123a2a] text-white'
                        : 'border-[#dce8e2] bg-[#fbfdfc] text-[#52625d] hover:border-[#b7d3c3]'
                    }`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>

              {!isLoadingProducts && recipes.length > 0 && (
                <p className="mt-2 text-[11px] text-[#61756b]">
                  {filteredRecipes.length === 0
                    ? 'No recipes match your current filter.'
                    : `Showing ${displayedRecipes.length} of ${filteredRecipes.length} matching ${filteredRecipes.length === 1 ? 'recipe' : 'recipes'}`}
                </p>
              )}

              <div
                className="mt-2 max-h-72 space-y-2 overflow-y-auto pr-0.5"
                aria-label="Choose bouquets or flowers"
              >
                {displayedRecipes.map((recipe) => {
                  const productId = recipe.product.product_id
                  const selectedQty = selectedQuantities[productId] ?? 0
                  const additionalCanMake = getAdditionalCanMake(recipe, committedInventory)
                  const isBaseOutOfStock = recipe.materials.length === 0 || recipe.can_make <= 0
                  const isBlockedBySelection = !isBaseOutOfStock && selectedQty === 0 && additionalCanMake <= 0
                  const isDisabled = isBaseOutOfStock || isBlockedBySelection

                  return (
                    <div
                      key={productId}
                      className={`flex items-center gap-3 rounded-xl border p-2.5 transition-colors ${
                        selectedQty > 0
                          ? 'border-[#78a98e] bg-[#eaf6ef]'
                          : isDisabled
                            ? 'border-[#e6e8eb] bg-[#f7f8f8] opacity-65'
                            : 'border-[#dce8e2] bg-white hover:border-[#b7d3c3]'
                      }`}
                    >
                      <RecipeThumbnail
                        imageUrl={recipe.product.image_url}
                        name={recipe.product.product_name}
                        caption={formatCurrency(recipe.product.selling_price)}
                        expandable
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-[#17392d]">
                            {recipe.product.product_name}
                          </span>
                          {selectedQty > 0 ? (
                            <span className="rounded-full bg-[#123a2a] px-2 py-0.5 text-[10px] font-semibold text-white">
                              In order · {selectedQty}
                            </span>
                          ) : isBaseOutOfStock ? (
                            <span className="rounded-full bg-[#fee2e2] px-2 py-0.5 text-[10px] font-semibold text-[#b42318]">
                              Out of stock
                            </span>
                          ) : isBlockedBySelection ? (
                            <span className="rounded-full bg-[#fff1c2] px-2 py-0.5 text-[10px] font-semibold text-[#b45309]">
                              Stock used by selection
                            </span>
                          ) : (
                            <span className="rounded-full bg-[#dcfce7] px-2 py-0.5 text-[10px] font-semibold text-[#16803c]">
                              Can make {additionalCanMake}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] leading-4 text-[#667085]">
                          {recipe.materials.length ? recipe.materials.map((material) => (
                            `${formatRecipeAmount(material.quantity_required)}x ${material.item_name}`
                          )).join(', ') : 'No ingredients configured'}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <span className="text-xs font-semibold text-[#17392d]">
                          {formatCurrency(recipe.product.selling_price)}
                        </span>
                        {selectedQty > 0 ? (
                          <div className="inline-flex h-7 items-center overflow-hidden rounded-full border border-[#78a98e] bg-white">
                            <button
                              type="button"
                              aria-label={`Remove one ${recipe.product.product_name}`}
                              onClick={() => updateRecipeQuantity(recipe, selectedQty - 1)}
                              className="flex h-full w-6 items-center justify-center text-[#123a2a] hover:bg-[#eaf6ef]"
                            >
                              <Minus size={11} aria-hidden="true" />
                            </button>
                            <span className="min-w-5 text-center text-[11px] font-semibold text-[#123a2a]">
                              {selectedQty}
                            </span>
                            <button
                              type="button"
                              aria-label={`Add one ${recipe.product.product_name}`}
                              disabled={additionalCanMake <= 0}
                              onClick={() => updateRecipeQuantity(recipe, selectedQty + 1)}
                              className="flex h-full w-6 items-center justify-center text-[#123a2a] hover:bg-[#eaf6ef] disabled:opacity-35"
                            >
                              <Plus size={11} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isDisabled}
                            onClick={() => updateRecipeQuantity(recipe, 1)}
                            className="rounded-full bg-[#123a2a] px-3 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-[#1b513a] disabled:cursor-not-allowed disabled:bg-[#cbd5d0] disabled:text-[#52625d]"
                          >
                            + Add
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}

                {filteredRecipes.length > visibleRecipeLimit && (
                  <button
                    type="button"
                    onClick={() => setVisibleRecipeLimit((limit) => limit + 20)}
                    className="w-full rounded-xl border border-[#dce8e2] bg-[#fbfdfc] py-2 text-xs font-semibold text-[#123a2a] transition-colors hover:bg-[#eaf4ee]"
                  >
                    Show more ({filteredRecipes.length - visibleRecipeLimit} remaining)
                  </button>
                )}
              </div>
            </div>
          </div>

          {aggregatedMaterials.length > 0 && (
            <div className="rounded-xl bg-[#f3f8f5] p-3 text-xs text-[#52625d]">
              <p className="font-semibold text-[#29483b]">Materials deducted on confirmation</p>
              <p className="mt-1">
                {aggregatedMaterials.map((material) => (
                  `${formatRecipeAmount(material.quantity_required)}x ${material.item_name}`
                )).join(', ')}
              </p>
              {hasStockShortage && (
                <p role="alert" className="mt-1.5 font-medium text-[#b42318]">
                  Exceeds stock:{' '}
                  {aggregatedMaterials
                    .filter((material) => material.shortage > 0)
                    .map((material) => (
                      `${material.item_name} (need ${formatRecipeAmount(material.quantity_required)}, have ${formatRecipeAmount(material.quantity_available)})`
                    ))
                    .join('; ')}
                </p>
              )}
            </div>
          )}

          {isLoadingProducts && (
            <p role="status" className="text-xs text-[#718078]">Loading active products…</p>
          )}
          {productError && (
            <p role="alert" className="rounded-xl bg-[#fff7f5] px-3 py-2 text-xs text-[#a33c32]">
              {productError}
            </p>
          )}
          {!isLoadingProducts && !productError && recipes.length === 0 && (
            <p role="alert" className="rounded-xl bg-[#fff7f5] px-3 py-2 text-xs text-[#a33c32]">
              No active products are available. Add an active product before creating an order.
            </p>
          )}
          {!isLoadingProducts && !productError && recipes.length > 0 && !hasAvailableRecipes && (
            <p role="alert" className="rounded-xl bg-[#fff7f5] px-3 py-2 text-xs text-[#a33c32]">
              All bouquets are currently out of stock. Restock ingredients before creating an order.
            </p>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-[#29483b]">
              Fulfillment
              <select
                value={fulfillmentType}
                onChange={(event) => setFulfillmentType(
                  event.target.value === 'Pick-up' ? 'Pick-up' : 'Delivery',
                )}
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              >
                <option value="Delivery">Delivery</option>
                <option value="Pick-up">Store Pickup</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-[#29483b]">
              Date &amp; time
              <input
                type="datetime-local"
                required
                min={minimumFulfillmentDate}
                value={fulfillmentDate}
                onChange={(event) => setFulfillmentDate(event.target.value)}
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-2 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              />
            </label>
          </div>

          {fulfillmentType === 'Delivery' && (
            <label className="block text-xs font-semibold text-[#29483b]">
              Delivery address
              <input
                type="text"
                required
                maxLength={250}
                autoComplete="street-address"
                value={deliveryAddress}
                onChange={(event) => setDeliveryAddress(event.target.value)}
                placeholder="Pala-o, Iligan City"
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              />
            </label>
          )}

          <div className="rounded-[14px] border border-[#e1ebe5] bg-white p-3">
            <p className="text-xs font-semibold text-[#29483b]">Add-ons &amp; gift note</p>
            {availableAddOns.length === 0 ? (
              <p className="mt-2 text-xs text-[#667085]">
                No add-ons configured. Manage add-ons from the Stocks → Add-Ons tab.
              </p>
            ) : (
              <div className="mt-2 flex flex-wrap gap-2">
                {availableAddOns.map((addOn) => {
                  const isChecked = selectedAddOnIds.includes(addOn.add_on_id)
                  return (
                    <label
                      key={addOn.add_on_id}
                      className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[#dce8e2] px-3 py-2 text-xs font-medium text-[#29483b]"
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={(event) => {
                          const checked = event.target.checked
                          setSelectedAddOnIds((current) => (
                            checked
                              ? [...current, addOn.add_on_id]
                              : current.filter((id) => id !== addOn.add_on_id)
                          ))
                        }}
                        className="h-4 w-4 accent-[#123a2a]"
                      />
                      {addOn.name} (+{formatCurrency(addOn.price)})
                    </label>
                  )
                })}
              </div>
            )}
            {showCardMessage && (
              <label className="mt-3 block text-xs font-semibold text-[#29483b]">
                Card message (optional)
                <textarea
                  rows={2}
                  maxLength={4000}
                  value={cardMessage}
                  onChange={(event) => setCardMessage(event.target.value)}
                  placeholder="Write a personal note for the recipient"
                  className="mt-1.5 w-full resize-y rounded-[12px] border border-[#dce8e2] bg-white px-3 py-2.5 text-sm font-normal text-[#17392d] outline-none placeholder:text-[#a0ada6] focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
                />
              </label>
            )}
          </div>

          <label className="block text-xs font-semibold text-[#29483b]">
            Special instructions (optional)
            <textarea
              rows={2}
              maxLength={4000}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="Any other bouquet or order instructions"
              className="mt-1.5 w-full resize-y rounded-[12px] border border-[#dce8e2] bg-white px-3 py-2.5 text-sm font-normal text-[#17392d] outline-none placeholder:text-[#a0ada6] focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-[#29483b]">
              Payment status
              <select
                value={paymentStatus}
                onChange={(event) => setPaymentStatus(
                  event.target.value === 'Paid' ? 'Paid' : 'Pending Verification',
                )}
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              >
                <option value="Pending Verification">Pending verification</option>
                <option value="Paid">Paid</option>
              </select>
            </label>
            <label className="block text-xs font-semibold text-[#29483b]">
              Payment method
              <select
                required
                value={paymentMethod}
                onChange={(event) => setPaymentMethod(event.target.value)}
                className="mt-1.5 h-11 w-full rounded-[12px] border border-[#dce8e2] bg-white px-3 text-sm font-normal text-[#17392d] outline-none focus:border-[#78a98e] focus:ring-2 focus:ring-[#d9f3e3]"
              >
                <option value="GCash">GCash</option>
                <option value="Cash">Cash</option>
                <option value="Bank Transfer">Bank transfer</option>
              </select>
            </label>
          </div>

          <div className="space-y-3 rounded-[14px] bg-[#eaf6ef] px-3.5 py-3">
            <div className="space-y-1.5 border-b border-[#d4e9dc] pb-3 text-xs">
              {pricing.items.map((item) => (
                <div key={item.product_id} className="flex justify-between gap-3">
                  <span className="min-w-0 truncate">{item.quantity}x {item.product_name}</span>
                  <span className="shrink-0">{formatCurrency(item.amount)}</span>
                </div>
              ))}
              {pricing.charges.map((charge) => (
                <div key={charge.label} className="flex justify-between gap-3">
                  <span>{charge.label}</span>
                  <span>+{formatCurrency(charge.amount)}</span>
                </div>
              ))}
              <div className="flex justify-between gap-3 pt-1 font-bold">
                <span>Total amount</span>
                <span>{formatCurrency(pricing.total)}</span>
              </div>
            </div>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-wide text-[#638071]">
                  Order status
                </p>
                <p className="mt-0.5 text-xs font-medium text-[#29483b]">
                  {paymentStatus === 'Paid'
                    ? 'Confirmed · payment verified (if stock is available)'
                    : 'Pending Payment · awaiting verification'}
                </p>
              </div>
            </div>
          </div>

          {formError && (
            <p role="alert" className="rounded-xl bg-[#fff7f5] px-3 py-2 text-xs text-[#a33c32]">
              {formError}
            </p>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="h-11 rounded-[13px] border border-[#dce8e2] bg-white text-sm font-semibold text-[#52625d] hover:bg-[#f5faf7] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={
                isSubmitting
                || isLoadingProducts
                || recipes.length === 0
                || selectedItems.length === 0
                || hasStockShortage
              }
              className="h-11 rounded-[13px] bg-[#123a2a] text-sm font-semibold text-white hover:bg-[#1b513a] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#123a2a] disabled:cursor-not-allowed disabled:opacity-55"
            >
              {isSubmitting ? 'Saving…' : 'Save Order'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}

function OrdersPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const location = useLocation()
  const [orders, setOrders] = useState<OrderRecord[]>([])
  const [selectedTab, setSelectedTab] = useState<OrderTab>(
    () => getInitialOrderTab(searchParams.get('tab')),
  )
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(
    () => getInitialStatusFilter(searchParams.get('status')),
  )
  const [search, setSearch] = useState('')
  const [isAddOrderOpen, setIsAddOrderOpen] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState(() => {
    const state = location.state as { notice?: string } | null
    return typeof state?.notice === 'string' ? state.notice : ''
  })
  const [todayKey] = useState(
    () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' }),
  )
  const searchKey = searchParams.toString()
  const [prevSearchKey, setPrevSearchKey] = useState(searchKey)

  if (searchKey !== prevSearchKey) {
    setPrevSearchKey(searchKey)
    const tabParam = searchParams.get('tab')
    const statusParam = searchParams.get('status')
    if (tabParam) {
      setSelectedTab(getInitialOrderTab(tabParam))
    }
    if (statusParam) {
      setStatusFilter(getInitialStatusFilter(statusParam))
    }
  }

  useEffect(() => {
    const state = location.state as { notice?: string } | null
    if (state?.notice) {
      window.history.replaceState({}, '')
    }
  }, [location.state])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 4000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const loadOrders = useCallback(async () => {
    try {
      const loadedOrders = await getOrders()
      setOrders(loadedOrders)
      setError('')
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load orders.')
    } finally {
      setIsLoading(false)
    }
  }, [])

  const handleOrderCreated = useCallback(async (
    scheduledAt: Date,
    result: PendingOrderResult,
  ) => {
    setIsAddOrderOpen(false)
    setSelectedTab(isSameDay(scheduledAt, new Date()) ? 'today' : 'upcoming')
    setStatusFilter(result.stock.available ? 'All' : 'Rejected')
    setSearch('')
    setNotice(
      result.stock.available
        ? `Order ${`#${String(result.order.order_id).padStart(4, '0')}`} added.`
        : 'Order saved as Rejected because stock is unavailable.',
    )
    setIsLoading(true)
    await loadOrders()
  }, [loadOrders])

  useEffect(() => {
    let active = true
    void getOrders()
      .then((loadedOrders) => {
        if (active) {
          setOrders(loadedOrders)
          setError('')
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Could not load orders.')
        }
      })
      .finally(() => {
        if (active) {
          setIsLoading(false)
        }
      })

    const syncOrders = () => {
      void getOrders()
        .then((loadedOrders) => {
          if (active) {
            setOrders(loadedOrders)
            setError('')
          }
        })
        .catch(() => {
          // Keep current orders if background refresh fails.
        })
    }

    const handleStorage = (event: StorageEvent) => {
      if (event.key === CATALOG_UPDATED_EVENT || event.key === DEMO_STATE_STORAGE_KEY) {
        syncOrders()
      }
    }

    window.addEventListener(CATALOG_UPDATED_EVENT, syncOrders)
    window.addEventListener('storage', handleStorage)
    window.addEventListener('focus', syncOrders)

    return () => {
      active = false
      window.removeEventListener(CATALOG_UPDATED_EVENT, syncOrders)
      window.removeEventListener('storage', handleStorage)
      window.removeEventListener('focus', syncOrders)
    }
  }, [])

  function handleTabChange(tab: OrderTab): void {
    setSelectedTab(tab)
    if (tab === 'completed' || statusFilter === 'Rejected' || selectedTab === 'all') {
      setStatusFilter('All')
    }
    if (searchParams.toString()) {
      setSearchParams({}, { replace: true })
    }
  }

  const visibleOrders = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    const sortDescending = Boolean(normalizedSearch)
      || selectedTab === 'completed'
      || statusFilter === 'Rejected'

    return orders
      .filter((record) => {
        const notes = parseOrderNotes(record)
        const searchableText = [
          record.order_number,
          record.customer_name,
          record.customer_phone ?? '',
          notes.recipientName ?? '',
          notes.recipientContactNumber ?? '',
          ...record.items.map((item) => item.product_name),
        ].join(' ').toLowerCase()

        if (normalizedSearch) return searchableText.includes(normalizedSearch)

        const scheduledKey = formatPhilippineDateKey(getScheduledDate(record))
        const status = record.order.order_status
        if (selectedTab === 'completed') return isFulfilled(status)
        if (selectedTab === 'all') return normalizedStatus(status) === 'confirmed'
        if (statusFilter === 'Rejected') return isRejected(status)
        if (isFinal(status) || !statusMatches(status, statusFilter)) return false
        if (selectedTab === 'today') return scheduledKey <= todayKey
        return scheduledKey > todayKey
      })
      .sort((first, second) => {
        const firstTime = getScheduledDate(first).getTime()
        const secondTime = getScheduledDate(second).getTime()
        if (firstTime !== secondTime) {
          return sortDescending ? secondTime - firstTime : firstTime - secondTime
        }
        return sortDescending
          ? second.order.order_id - first.order.order_id
          : first.order.order_id - second.order.order_id
      })
  }, [orders, search, selectedTab, statusFilter, todayKey])

  const pendingOrdersByTab = useMemo(() => {
    let today = 0
    let upcoming = 0
    for (const order of orders) {
      if (isFinal(order.order.order_status) || !statusMatches(order.order.order_status, 'Pending')) {
        continue
      }
      const scheduledKey = formatPhilippineDateKey(getScheduledDate(order))
      if (scheduledKey <= todayKey) today += 1
      else upcoming += 1
    }
    return { today, upcoming }
  }, [orders, todayKey])

  const todayLabel = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'Asia/Manila',
  }).format(parsePhilippineDate(todayKey)).toUpperCase()
  const isTodayQueue = !search.trim() && selectedTab === 'today' && statusFilter !== 'Rejected'

  return (
    <div className="pb-5 md:pb-10">
      <SearchActionBar
        value={search}
        onChange={setSearch}
        searchLabel="Search orders"
        placeholder="Search Orders..."
        actionLabel="Add Order"
        onActionClick={() => setIsAddOrderOpen(true)}
      />

      <div className="px-5 pt-2.5 md:mx-auto md:max-w-[1120px] md:px-8 md:pt-4 lg:px-10">
        <div
          role="tablist"
          aria-label="Order date"
          className="grid h-[32px] grid-cols-3 rounded-[11px] bg-[#e8edeb] p-[3px] md:h-[40px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'today'}
            onClick={() => handleTabChange('today')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'today'
                ? 'bg-white font-semibold text-[#17252f] shadow-sm'
                : 'font-medium text-[#667085]'
            }`}
          >
            Today&apos;s Orders
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'upcoming'}
            onClick={() => handleTabChange('upcoming')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'upcoming'
                ? 'bg-white font-semibold text-[#17252f] shadow-sm'
                : 'font-medium text-[#667085]'
            }`}
          >
            Upcoming
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'completed'}
            onClick={() => handleTabChange('completed')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'completed'
                ? 'bg-white font-semibold text-[#17252f] shadow-sm'
                : 'font-medium text-[#667085]'
            }`}
          >
            Completed
          </button>
        </div>

        {selectedTab !== 'completed' && selectedTab !== 'all' && (
          <div
            aria-label="Filter orders by status"
            className="mt-2.5 flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:mt-3 md:gap-2"
          >
            {statusFilters.map((filter) => (
              <button
                key={filter}
                type="button"
                aria-pressed={statusFilter === filter}
                onClick={() => {
                  setStatusFilter(filter)
                  if (searchParams.toString()) {
                    setSearchParams({}, { replace: true })
                  }
                }}
                className={`flex-auto whitespace-nowrap rounded-full border px-2.5 py-1 text-[10px] leading-[14px] shadow-[0_1px_3px_rgba(54,36,36,0.06)] md:flex-none md:px-4 md:py-1.5 md:text-xs ${
                  statusFilter === filter
                    ? 'border-[#cf454b] bg-[#cf454b] font-medium text-white'
                    : 'border-[#e5e0e0] bg-white text-[#667085]'
                }`}
              >
                {filter}
              </button>
            ))}
          </div>
        )}

        {!search.trim()
          && (selectedTab === 'today' || selectedTab === 'upcoming')
          && (statusFilter === 'Pending' || statusFilter === 'All')
          && (selectedTab === 'today'
            ? pendingOrdersByTab.upcoming > 0
            : pendingOrdersByTab.today > 0)
          && (
            <p className="mt-2 text-[10px] leading-4 text-[#667085] md:text-xs">
              {selectedTab === 'today'
                ? `${pendingOrdersByTab.upcoming} pending payment ${pendingOrdersByTab.upcoming === 1 ? 'order is' : 'orders are'} in Upcoming.`
                : `${pendingOrdersByTab.today} pending payment ${pendingOrdersByTab.today === 1 ? 'order is' : 'orders are'} in Today’s Orders.`}{' '}
              <button
                type="button"
                onClick={() => {
                  const targetTab: OrderTab = selectedTab === 'today' ? 'upcoming' : 'today'
                  setSelectedTab(targetTab)
                  setStatusFilter('Pending')
                  setSearchParams({ tab: targetTab, status: 'Pending' }, { replace: true })
                }}
                className="font-medium text-[#a92f35] underline underline-offset-2"
              >
                View {selectedTab === 'today' ? 'Upcoming' : 'Today’s Orders'}
              </button>
            </p>
          )}

        <div className="mb-2 mt-3 flex items-center justify-between md:mb-3 md:mt-5">
          <h2 className="text-[14px] font-semibold text-[#17252f] md:text-base">
            {isTodayQueue ? (
              <>
                Today&apos;s Queue: <span className="font-bold text-[#172b26]">{visibleOrders.length}</span>
              </>
            ) : (
              <>
                {search.trim()
                  ? 'Search Results'
                  : selectedTab === 'completed'
                    ? 'Completed Orders'
                    : selectedTab === 'all'
                      ? 'Confirmed Orders'
                    : statusFilter === 'Rejected'
                      ? 'Rejected Orders'
                      : 'Upcoming Orders'}
                <span className="ml-1 font-medium text-[#8b7b79]">({visibleOrders.length})</span>
              </>
            )}
          </h2>
          {isTodayQueue && (
            <span className="text-[9px] font-medium text-[#52625d] md:text-[10px]">{todayLabel}</span>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="mb-3 rounded-xl border border-[#fecaca] bg-white px-3 py-2 text-xs text-[#b42318]"
          >
            <p>{error}</p>
            <button
              type="button"
              onClick={() => {
                setIsLoading(true)
                void loadOrders()
              }}
              className="mt-1 underline"
            >
              Retry
            </button>
          </div>
        )}

        {notice && (
          <div
            role="status"
            className={`mb-3 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs font-medium shadow-sm ${
              notice.toLowerCase().includes('rejected')
                ? 'border-[#f2d5d5] bg-[#fff7f7] text-[#8f353a]'
                : 'border-[#bbf7d0] bg-[#f0fdf4] text-[#166534]'
            }`}
          >
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice('')}
              aria-label="Dismiss message"
              className="opacity-70 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {isLoading ? (
          <p className="py-8 text-center text-xs text-[#667085]">Loading orders…</p>
        ) : visibleOrders.length === 0 ? (
          <div className="rounded-xl border border-[#e6e8eb] bg-white p-5 text-center text-xs text-[#667085]">
            No orders match this view.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {visibleOrders.map((record) => {
              const scheduledDate = getScheduledDate(record)
              const scheduledKey = formatPhilippineDateKey(scheduledDate)
              const deliveredDate = record.order.delivered_at
                ? parsePhilippineDate(record.order.delivered_at)
                : null
              const displayDate = selectedTab === 'completed'
                && deliveredDate
                && Number.isFinite(deliveredDate.getTime())
                ? deliveredDate
                : scheduledDate
              const showDatePill = selectedTab === 'completed' || scheduledKey !== todayKey
              const isPending = normalizedStatus(record.order.order_status) === 'pending payment'
              const isOverdue = !isFinal(record.order.order_status) && scheduledKey < todayKey

              return (
                <Link
                  key={record.order.order_id}
                  to={`/orders/${record.order.order_id}`}
                  aria-label={`View ${record.order_number}, ${record.customer_name}`}
                  className="flex flex-col rounded-[14px] border border-[#e5e2e2] bg-white px-4 py-3 shadow-[0_2px_6px_rgba(0,0,0,0.06)] transition-colors hover:border-[#e6c4c7] hover:bg-[#fffafa] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#cf454b]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 leading-4">
                      <span className="mr-1.5 text-[11px] font-semibold text-[#667085]">
                        {record.order_number}
                      </span>
                      <span className="text-[14px] font-bold text-[#172b26]">
                        {record.customer_name}
                      </span>
                    </p>
                    <div className="shrink-0 text-right text-[11px] leading-[14px] md:text-xs">
                      <div className="flex items-center justify-end gap-1 whitespace-nowrap">
                        {showDatePill && (
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[8px] font-medium md:text-[9px] ${
                              selectedTab !== 'completed' && isOverdue
                                ? 'bg-[#fff0f1] text-[#a92f35]'
                                : 'bg-[#f2f4f3] text-[#667085]'
                            }`}
                          >
                            {formatOrderDate(displayDate, todayKey)}
                          </span>
                        )}
                        <span className="font-semibold">{formatTime(displayDate)}</span>
                      </div>
                      <div className="text-[#52625d]">
                        {record.fulfillment?.fulfillment_type ?? parseOrderNotes(record).fulfillmentType ?? 'Delivery'}
                      </div>
                    </div>
                  </div>

                  <div className="my-2 border-t border-[#eeeeee]" />

                  <ul className="space-y-1 text-[12px] leading-[1.4]">
                    {record.items.map((item) => (
                      <li key={item.order_item_id} className="min-w-0">
                        <span className="mr-1.5 font-bold text-[#344054]">{item.quantity}x</span>
                        <span className="font-normal text-[#667085]">{item.product_name}</span>
                        {getReadableItemDetails(item.details) && (
                          <span className="ml-1 block break-words text-[9px] text-[#667085] md:text-[10px]">
                            {getReadableItemDetails(item.details)}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>

                  <div className="mt-auto flex flex-wrap items-center gap-1.5 pt-2.5">
                    {isOverdue && (
                      <span className="shrink-0 rounded-full bg-[#fff0f1] px-2 py-1 text-[8px] font-medium leading-[10px] text-[#a92f35] md:text-[9px]">
                        Overdue
                      </span>
                    )}
                    {isPending && (
                      <span
                        className={`max-w-[57%] rounded-full px-2 py-1 text-[8px] font-medium leading-[10px] md:text-[9px] ${
                          record.stock.available
                            ? 'bg-[#dcfce7] text-[#16803c]'
                            : 'bg-[#fee2e2] text-[#b42318]'
                        }`}
                      >
                        {record.stock.available
                          ? 'Stock Available'
                          : 'Stock Unavailable · Action Needed'}
                      </span>
                    )}
                    {isPending && (
                      <span
                        className={`shrink-0 rounded-full px-2 py-1 text-[8px] font-medium leading-[10px] md:text-[9px] ${
                          record.payment?.receipt_image_path
                            ? 'bg-[#e0f2fe] text-[#0369a1]'
                            : 'bg-[#f2f4f7] text-[#667085]'
                        }`}
                      >
                        {record.payment?.receipt_image_path ? 'Receipt Attached' : 'No Receipt Yet'}
                      </span>
                    )}
                    <span
                      className={`shrink-0 rounded-full px-2 py-1 text-[8px] font-medium leading-[10px] md:text-[9px] ${
                        isPending
                          ? 'bg-[#fff1c2] text-[#b45309]'
                          : isRejected(record.order.order_status) || normalizedStatus(record.order.order_status) === 'expired'
                            ? 'bg-[#fee2e2] text-[#b42318]'
                            : 'bg-[#dcfce7] text-[#16803c]'
                      }`}
                    >
                      {record.order.order_status}
                    </span>
                    <span className="ml-auto shrink-0 text-[9px] text-[#98a2b3]">Details</span>
                  </div>
                </Link>
              )
            })}
          </div>
        )}
      </div>

      {isAddOrderOpen && (
        <AddOrderModal
          onClose={() => setIsAddOrderOpen(false)}
          onCreated={handleOrderCreated}
        />
      )}
    </div>
  )
}

export default OrdersPage