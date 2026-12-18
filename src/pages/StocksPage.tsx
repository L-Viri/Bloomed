import { ChevronDown, ChevronUp, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import SearchActionBar from '../components/SearchActionBar'
import {
  createAddOn,
  createInventoryItem,
  createInventoryRestockBatches,
  deleteAddOn,
  deleteInventoryItem,
  deleteInventoryRestockBatch,
  deleteWasteLogEntry,
  getAddOns,
  getInventoryRecipeNames,
  getInventoryRestockBatches,
  getInventoryItems,
  getWasteLogEntries,
  logWasteBatches,
  restoreInventoryRestockBatch,
  restoreWasteLogEntry,
  undoInventoryRestockSubmission,
  undoWasteLogSubmission,
  type AddOnItem,
  type InventoryRestockBatch,
  type InventoryListItem,
  type NewInventoryItemInput,
  type RestockBatchInput,
  type WasteBatchInput,
  type WasteLogEntry,
} from '../services/flowerShopService'

type StockTab = 'stock' | 'waste' | 'addons'
type StockFilter = 'All' | 'Fresh Stems' | 'Materials' | 'Low/To Expire'

const stockFilters: StockFilter[] = ['All', 'Fresh Stems', 'Materials', 'Low/To Expire']
const wasteFilters: StockFilter[] = ['All', 'Fresh Stems', 'Materials']
const MANILA_TIME_ZONE = 'Asia/Manila'

interface BatchExpiry {
  expiresAt: Date
  daysLeft: number
}

interface ActiveBatch {
  batch: InventoryRestockBatch
  expiry: BatchExpiry | null
}

interface UndoToast {
  id: number
  message: string
  undo: () => Promise<void>
}

interface StagedRestockItem {
  item: InventoryListItem
  quantity: string
  receivedDate: string
  expiryDate: string
  unitCost: string
}

interface WasteSource {
  key: string
  item: InventoryListItem
  transactionId: number | null
  isOpeningStock: boolean
  remainingQuantity: number
  transactionDate: string | null
}

interface StagedWasteItem extends WasteSource {
  quantity: number
  reason: string
}

function formatQuantity(quantity: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(quantity)
}

function formatDateInput(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = parts.find((part) => part.type === 'year')?.value ?? ''
  const month = parts.find((part) => part.type === 'month')?.value ?? ''
  const day = parts.find((part) => part.type === 'day')?.value ?? ''
  return `${year}-${month}-${day}`
}

function getDefaultExpiryDate(): string {
  const [year, month, day] = formatDateInput(new Date()).split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + 7))
  return formatDateInput(date)
}

function parseSupabaseTimestampAsUtc(timestamp: string): Date {
  const hasTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
  const isoTimestamp = timestamp.includes('T') ? timestamp : timestamp.replace(' ', 'T')
  return new Date(hasTimezone ? isoTimestamp : `${isoTimestamp}Z`)
}

function getManilaDayNumber(date: Date): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: MANILA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const year = Number(parts.find((part) => part.type === 'year')?.value)
  const month = Number(parts.find((part) => part.type === 'month')?.value)
  const day = Number(parts.find((part) => part.type === 'day')?.value)
  return Date.UTC(year, month - 1, day)
}

function formatManilaDate(date: Date): string {
  if (!Number.isFinite(date.getTime())) return 'Unknown date'
  return new Intl.DateTimeFormat('en-US', {
    timeZone: MANILA_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(date).replace(/^([A-Z][a-z]{2}) /, '$1. ')
}

function getBatchExpiry(
  batch: InventoryRestockBatch,
  item: InventoryListItem,
): BatchExpiry | null {
  if (batch.expires_at) {
    const expiresAt = parseSupabaseTimestampAsUtc(batch.expires_at)
    if (!Number.isFinite(expiresAt.getTime())) return null
    const daysLeft = Math.round((getManilaDayNumber(expiresAt) - getManilaDayNumber(new Date()))
      / (24 * 60 * 60 * 1000))
    return { expiresAt, daysLeft }
  }
  if (batch.expires_at === null) return null

  const shelfLifeDays = item.typical_shelf_life_days === undefined
    ? (item.category === 'Fresh Stems' ? 7 : null)
    : item.typical_shelf_life_days
  if (!shelfLifeDays || shelfLifeDays < 1) return null

  const addedAt = parseSupabaseTimestampAsUtc(batch.transaction_date)
  if (!Number.isFinite(addedAt.getTime())) return null
  const expiresAt = new Date(addedAt.getTime() + shelfLifeDays * 24 * 60 * 60 * 1000)
  const daysLeft = Math.round((getManilaDayNumber(expiresAt) - getManilaDayNumber(new Date()))
    / (24 * 60 * 60 * 1000))
  return { expiresAt, daysLeft }
}

function formatExpiry(expiry: BatchExpiry): string {
  const expiryDate = formatManilaDate(expiry.expiresAt)
  if (expiry.daysLeft < 0) {
    const daysAgo = Math.abs(expiry.daysLeft)
    return `Expired ${expiryDate} · ${daysAgo} day${daysAgo === 1 ? '' : 's'} ago`
  }
  if (expiry.daysLeft === 0) return `Expires ${expiryDate} · today`
  return `Expires ${expiryDate} · ${expiry.daysLeft} day${expiry.daysLeft === 1 ? '' : 's'} left`
}

function getExpiryTextColor(daysLeft: number): string {
  if (daysLeft <= 2) return 'text-[#b42318]'
  if (daysLeft === 3) return 'text-[#b45309]'
  return 'text-[#16803c]'
}

function StocksPage() {
  const [searchParams] = useSearchParams()
  const requestedItemId = searchParams.get('item')
  const [highlightedInventoryId, setHighlightedInventoryId] = useState<number | null>(() => {
    const itemId = Number(requestedItemId)
    return requestedItemId && Number.isSafeInteger(itemId) && itemId > 0 ? itemId : null
  })
  const [inventory, setInventory] = useState<InventoryListItem[]>([])
  const [restockBatches, setRestockBatches] = useState<InventoryRestockBatch[]>([])
  const [wasteEntries, setWasteEntries] = useState<WasteLogEntry[]>([])
  const [addOns, setAddOns] = useState<AddOnItem[]>([])
  const [expandedInventoryIds, setExpandedInventoryIds] = useState<Set<number>>(() => new Set())
  const [selectedTab, setSelectedTab] = useState<StockTab>('stock')
  const [filter, setFilter] = useState<StockFilter>('All')
  const [search, setSearch] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [isRestockOpen, setIsRestockOpen] = useState(false)
  const [isWasteLogOpen, setIsWasteLogOpen] = useState(false)
  const [isAddOnModalOpen, setIsAddOnModalOpen] = useState(false)
  const [addOnName, setAddOnName] = useState('')
  const [addOnPrice, setAddOnPrice] = useState('')
  const [addOnDescription, setAddOnDescription] = useState('')
  const [addOnFormError, setAddOnFormError] = useState('')
  const [addOnToDelete, setAddOnToDelete] = useState<AddOnItem | null>(null)
  const [addOnDeleteError, setAddOnDeleteError] = useState('')
  const [inventoryToDelete, setInventoryToDelete] = useState<InventoryListItem | null>(null)
  const [inventoryDeleteError, setInventoryDeleteError] = useState('')
  const [selectedRestockItemId, setSelectedRestockItemId] = useState('')
  const [stagedRestockItems, setStagedRestockItems] = useState<StagedRestockItem[]>([])
  const [stagedWasteItems, setStagedWasteItems] = useState<StagedWasteItem[]>([])
  const [recipeNamesByInventoryId, setRecipeNamesByInventoryId] = useState<Record<number, string[]>>({})
  const [newItemName, setNewItemName] = useState('')
  const [newItemCategory, setNewItemCategory] = useState<NewInventoryItemInput['category']>('Fresh Stems')
  const [newItemUnit, setNewItemUnit] = useState('stems')
  const [newItemReorderLevel, setNewItemReorderLevel] = useState('10')
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [undoToast, setUndoToast] = useState<UndoToast | null>(null)

  useEffect(() => {
    let active = true
    const handleError = (loadError: unknown) => {
      if (active) {
        setError(loadError instanceof Error ? loadError.message : 'Could not load stock data.')
        setIsLoading(false)
      }
    }

    void Promise.all([
      getInventoryItems(),
      getInventoryRestockBatches(),
      getWasteLogEntries(),
      getInventoryRecipeNames(),
      getAddOns(),
    ])
      .then(([items, batches, entries, recipeNames, loadedAddOns]) => {
        if (!active) return
        setInventory(items)
        setRestockBatches(batches)
        setWasteEntries(entries)
        setRecipeNamesByInventoryId(recipeNames)
        setAddOns(loadedAddOns)
        setError('')
        setIsLoading(false)
      })
      .catch(handleError)

    return () => {
      active = false
    }
  }, [selectedTab])

  useEffect(() => {
    if (!requestedItemId || isLoading) return
    const inventoryItemId = Number(requestedItemId)
    if (
      !Number.isSafeInteger(inventoryItemId)
      || inventoryItemId <= 0
      || !inventory.some((item) => item.inventory_item_id === inventoryItemId)
    ) {
      return
    }

    const animationFrameId = window.requestAnimationFrame(() => {
      document.getElementById(`stock-item-${inventoryItemId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    const timeoutId = window.setTimeout(() => setHighlightedInventoryId(null), 2500)

    return () => {
      window.cancelAnimationFrame(animationFrameId)
      window.clearTimeout(timeoutId)
    }
  }, [inventory, isLoading, requestedItemId])

  useEffect(() => {
    if (!isRestockOpen && !isWasteLogOpen && !isAddOnModalOpen && !addOnToDelete) return
    function handleEscape(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || isSaving) return
      setIsRestockOpen(false)
      setIsWasteLogOpen(false)
      setIsAddOnModalOpen(false)
      setAddOnFormError('')
      setAddOnToDelete(null)
      setAddOnDeleteError('')
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [addOnToDelete, isAddOnModalOpen, isRestockOpen, isSaving, isWasteLogOpen])

  useEffect(() => {
    if (!undoToast) return
    const timeoutId = window.setTimeout(() => setUndoToast(null), 6000)
    return () => window.clearTimeout(timeoutId)
  }, [undoToast])

  const inventoryByName = useMemo(
    () => new Map(inventory.map((item) => [item.item_name, item])),
    [inventory],
  )

  const batchesByInventoryId = useMemo(() => {
    const grouped = new Map<number, InventoryRestockBatch[]>()
    restockBatches.forEach((batch) => {
      const current = grouped.get(batch.inventory_item_id) ?? []
      current.push(batch)
      grouped.set(batch.inventory_item_id, current)
    })
    return grouped
  }, [restockBatches])

  const activeBatchesByInventoryId = useMemo(() => {
    const grouped = new Map<number, ActiveBatch[]>()
    inventory.forEach((item) => {
      const activeBatches = (batchesByInventoryId.get(item.inventory_item_id) ?? [])
        .filter((batch) => batch.remaining_quantity > 0)
        .map((batch) => ({ batch, expiry: getBatchExpiry(batch, item) }))
        .sort((first, second) => {
          if (first.expiry && second.expiry && first.expiry.expiresAt.getTime() !== second.expiry.expiresAt.getTime()) {
            return first.expiry.expiresAt.getTime() - second.expiry.expiresAt.getTime()
          }
          if (first.expiry && !second.expiry) return -1
          if (!first.expiry && second.expiry) return 1
          return first.batch.transaction_date.localeCompare(second.batch.transaction_date)
        })
      grouped.set(item.inventory_item_id, activeBatches)
    })
    return grouped
  }, [batchesByInventoryId, inventory])

  const wasteSources = useMemo(() => inventory.flatMap((item) => {
    const sources: WasteSource[] = []
    const openingQuantity = item.opening_stock_remaining ?? 0
    if (openingQuantity > 0) {
      sources.push({
        key: `opening-${item.inventory_item_id}`,
        item,
        transactionId: null,
        isOpeningStock: true,
        remainingQuantity: openingQuantity,
        transactionDate: null,
      })
    }
    const itemBatches = [...(activeBatchesByInventoryId.get(item.inventory_item_id) ?? [])]
    itemBatches
      .sort((first, second) => first.batch.transaction_date.localeCompare(second.batch.transaction_date))
      .forEach(({ batch }) => {
        sources.push({
          key: `batch-${batch.transaction_id}`,
          item,
          transactionId: batch.transaction_id,
          isOpeningStock: false,
          remainingQuantity: batch.remaining_quantity,
          transactionDate: batch.transaction_date,
        })
      })
    return sources
  }), [activeBatchesByInventoryId, inventory])

  const filteredInventory = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return inventory.filter((item) => {
      const isLowStock = item.quantity_available <= item.reorder_level
      const isNearExpiry = item.expires_in_days !== null && item.expires_in_days <= 3
        || (activeBatchesByInventoryId.get(item.inventory_item_id) ?? [])
          .some(({ expiry }) => expiry !== null && expiry.daysLeft <= 3)
      const matchesFilter = filter === 'All'
        || (filter === 'Low/To Expire' && (isLowStock || isNearExpiry))
        || (filter !== 'Low/To Expire' && item.category === filter)
      return matchesFilter
        && (!normalizedSearch || `${item.item_name} ${item.category}`.toLowerCase().includes(normalizedSearch))
    })
  }, [activeBatchesByInventoryId, filter, inventory, search])

  const filteredWaste = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return wasteEntries.filter((entry) => {
      const inventoryItem = inventoryByName.get(entry.item_name)
      const matchesFilter = filter === 'All'
        || (filter !== 'Low/To Expire' && inventoryItem?.category === filter)
      return matchesFilter
        && (!normalizedSearch || `${entry.item_name} ${entry.waste_reason}`.toLowerCase().includes(normalizedSearch))
    })
  }, [filter, inventoryByName, search, wasteEntries])

  const filteredAddOns = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return addOns.filter((addOn) => (
      !normalizedSearch
      || `${addOn.name} ${addOn.description}`.toLowerCase().includes(normalizedSearch)
    ))
  }, [addOns, search])

  const visibleFilters = selectedTab === 'stock' ? stockFilters : wasteFilters

  async function refreshStocks(): Promise<void> {
    const [items, batches, entries, recipeNames, loadedAddOns] = await Promise.all([
      getInventoryItems(),
      getInventoryRestockBatches(),
      getWasteLogEntries(),
      getInventoryRecipeNames(),
      getAddOns(),
    ])
    setInventory(items)
    setRestockBatches(batches)
    setWasteEntries(entries)
    setRecipeNamesByInventoryId(recipeNames)
    setAddOns(loadedAddOns)
  }

  function openAddOnDialog(): void {
    setAddOnName('')
    setAddOnPrice('')
    setAddOnDescription('')
    setAddOnFormError('')
    setError('')
    setNotice('')
    setIsAddOnModalOpen(true)
  }

  async function handleCreateAddOn(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setAddOnFormError('')
    setIsSaving(true)
    try {
      const created = await createAddOn({
        name: addOnName,
        price: Number(addOnPrice),
        description: addOnDescription,
      })
      const loadedAddOns = await getAddOns()
      setAddOns(loadedAddOns)
      setIsAddOnModalOpen(false)
      setNotice(`"${created.name}" added to order add-ons.`)
    } catch (creationError) {
      setAddOnFormError(
        creationError instanceof Error ? creationError.message : 'Could not add this add-on.',
      )
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteAddOn(): Promise<void> {
    if (!addOnToDelete) return

    setIsSaving(true)
    setAddOnDeleteError('')
    setError('')
    setNotice('')
    try {
      await deleteAddOn(addOnToDelete.add_on_id)
      setAddOns((current) => current.filter((item) => item.add_on_id !== addOnToDelete.add_on_id))
      setNotice(`"${addOnToDelete.name}" removed from order add-ons.`)
      setAddOnToDelete(null)
    } catch (deleteError) {
      const message = deleteError instanceof Error
        ? deleteError.message
        : 'Could not remove this add-on.'
      setAddOnDeleteError(message)
      setError(message)
    } finally {
      setIsSaving(false)
    }
  }

  function focusStagedCard(cardId: string): void {
    window.requestAnimationFrame(() => {
      const card = document.getElementById(cardId)
      card?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      card?.focus({ preventScroll: true })
    })
  }

  function stageRestockItem(item: InventoryListItem): void {
    const cardId = `restock-card-${item.inventory_item_id}`
    if (stagedRestockItems.some((staged) => staged.item.inventory_item_id === item.inventory_item_id)) {
      focusStagedCard(cardId)
      return
    }
    setStagedRestockItems((current) => [
      ...current,
      {
        item,
        quantity: '',
        receivedDate: formatDateInput(new Date()),
        expiryDate: item.category === 'Fresh Stems'
          ? getDefaultExpiryDate()
          : '',
        unitCost: item.unit_cost === undefined ? '' : String(item.unit_cost),
      },
    ])
    focusStagedCard(cardId)
  }

  function stageWasteSource(source: WasteSource): void {
    const cardId = `waste-card-${source.key}`
    if (stagedWasteItems.some((staged) => staged.key === source.key)) {
      focusStagedCard(cardId)
      return
    }
    setStagedWasteItems((current) => [...current, { ...source, quantity: 0, reason: '' }])
    focusStagedCard(cardId)
  }

  function handleRestockItemSelection(value: string): void {
    if (value === 'new') {
      setSelectedRestockItemId((current) => current === 'new' ? '' : 'new')
      return
    }

    setSelectedRestockItemId(value)
    const item = inventory.find(
      (candidate) => candidate.inventory_item_id === Number(value),
    )
    if (item) {
      stageRestockItem(item)
      setSelectedRestockItemId('')
    }
  }

  function openRestockDialog(): void {
    setStagedRestockItems([])
    setSelectedRestockItemId('')
    setNewItemName('')
    setNewItemCategory('Fresh Stems')
    setNewItemUnit('stems')
    setNewItemReorderLevel('10')
    setError('')
    setNotice('')
    setIsRestockOpen(true)
  }

  function openWasteLogDialog(): void {
    setStagedWasteItems([])
    setError('')
    setNotice('')
    setIsWasteLogOpen(true)
  }

  async function handleRestock(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (
      stagedRestockItems.length === 0
      || stagedRestockItems.some((item) => !(Number(item.quantity) > 0))
    ) return

    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      const inputs: RestockBatchInput[] = stagedRestockItems.map((item) => ({
        inventory_item_id: item.item.inventory_item_id,
        quantity: Number(item.quantity),
        expires_in_days: null,
        received_date: item.receivedDate,
        expiry_date: item.item.category === 'Fresh Stems' ? item.expiryDate : null,
        unit_cost: item.unitCost.trim() ? Number(item.unitCost) : null,
      }))
      const results = await createInventoryRestockBatches(inputs)
      await refreshStocks()
      const transactionIds = results.map((result) => result.batch.transaction_id)
      const loggedCount = transactionIds.length
      const noticeMessage = `${loggedCount} stock batch${loggedCount === 1 ? '' : 'es'} logged.`
      setNotice(noticeMessage)
      setUndoToast({
        id: Date.now(),
        message: noticeMessage,
        undo: async () => {
          await undoInventoryRestockSubmission(transactionIds)
          await refreshStocks()
          setNotice('The stock submission was undone.')
        },
      })
      setIsRestockOpen(false)
    } catch (restockError) {
      setError(restockError instanceof Error ? restockError.message : 'Could not log this restock.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleCreateRestockItem(): Promise<void> {
    const normalizedName = newItemName.trim().replace(/\s+/g, ' ')
    const existingItem = inventory.find(
      (item) => item.item_name.trim().toLowerCase() === normalizedName.toLowerCase(),
    )
    if (existingItem) {
      setError('')
      setNewItemName('')
      handleRestockItemSelection(String(existingItem.inventory_item_id))
      setNotice(`"${existingItem.item_name}" already exists — selected it for you below.`)
      return
    }

    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      const item = await createInventoryItem({
        item_name: normalizedName,
        category: newItemCategory,
        unit: newItemUnit,
        starting_quantity: 0,
        reorder_level: Number(newItemReorderLevel),
        unit_cost: 0,
        received_date: formatDateInput(new Date()),
        expiry_date: newItemCategory === 'Fresh Stems' ? getDefaultExpiryDate() : null,
      })
      setSelectedRestockItemId('')
      setNewItemName('')
      stageRestockItem(item.item)
      setNotice(`${item.item.item_name} created. Enter a quantity to log its stock.`)
      await refreshStocks()
    } catch (creationError) {
      setError(creationError instanceof Error ? creationError.message : 'Could not create this inventory item.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleWasteLog(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (
      stagedWasteItems.length === 0
      || stagedWasteItems.some((item) => item.quantity <= 0 || !item.reason.trim())
    ) return

    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      const inputs: WasteBatchInput[] = stagedWasteItems.map((item) => ({
        inventory_item_id: item.item.inventory_item_id,
        quantity: item.quantity,
        reason: item.reason.trim(),
        source_transaction_id: item.transactionId,
        source_opening_stock: item.isOpeningStock,
      }))
      const submission = await logWasteBatches(inputs)
      await refreshStocks()
      setNotice(`${submission.entries.length} waste entr${submission.entries.length === 1 ? 'y' : 'ies'} logged.`)
      setUndoToast({
        id: Date.now(),
        message: `${submission.entries.length} waste entr${submission.entries.length === 1 ? 'y' : 'ies'} logged.`,
        undo: async () => {
          await undoWasteLogSubmission(submission.waste_log_id)
          await refreshStocks()
          setNotice('The waste submission was undone.')
        },
      })
      setIsWasteLogOpen(false)
    } catch (wasteError) {
      setError(wasteError instanceof Error ? wasteError.message : 'Could not log this waste.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteBatch(batch: InventoryRestockBatch): Promise<void> {
    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      const result = await deleteInventoryRestockBatch(batch.transaction_id)
      setInventory((current) => current.map((item) => (
        item.inventory_item_id === result.item.inventory_item_id
          ? { ...item, quantity_available: result.item.quantity_available }
          : item
      )))
      setRestockBatches((current) => current.filter(
        (currentBatch) => currentBatch.transaction_id !== batch.transaction_id,
      ))
      setNotice('The stock batch was deleted.')
      setUndoToast({
        id: Date.now(),
        message: `${formatQuantity(batch.quantity_changed)}-unit stock batch deleted.`,
        undo: async () => {
          const undoResult = await restoreInventoryRestockBatch(batch)
          setInventory((current) => current.map((item) => (
            item.inventory_item_id === undoResult.item.inventory_item_id
              ? { ...item, quantity_available: undoResult.item.quantity_available }
              : item
          )))
          setRestockBatches((current) => [...current, undoResult.batch].sort(
            (first, second) => first.transaction_date.localeCompare(second.transaction_date),
          ))
          setNotice('The stock batch was restored.')
        },
      })
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Could not delete this stock batch.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteInventoryItem(): Promise<void> {
    if (!inventoryToDelete) return

    setIsSaving(true)
    setInventoryDeleteError('')
    setError('')
    setNotice('')
    try {
      await deleteInventoryItem(inventoryToDelete.inventory_item_id)
      setInventory((current) => current.filter(
        (item) => item.inventory_item_id !== inventoryToDelete.inventory_item_id,
      ))
      setExpandedInventoryIds((current) => {
        const next = new Set(current)
        next.delete(inventoryToDelete.inventory_item_id)
        return next
      })
      setInventoryToDelete(null)
      setNotice(`${inventoryToDelete.item_name} deleted.`)
    } catch (deleteError) {
      const message = deleteError instanceof Error
        ? deleteError.message
        : 'Could not delete this inventory item.'
      setInventoryDeleteError(message)
      setError(message)
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteWasteEntry(entry: WasteLogEntry): Promise<void> {
    setIsSaving(true)
    setError('')
    setNotice('')
    try {
      const deleted = await deleteWasteLogEntry(entry.waste_log_item_id)
      await refreshStocks()
      setNotice('The waste entry was deleted.')
      setUndoToast({
        id: Date.now(),
        message: `${entry.item_name} waste entry deleted.`,
        undo: async () => {
          await restoreWasteLogEntry(deleted.entry)
          await refreshStocks()
          setNotice('The waste entry was restored.')
        },
      })
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Could not delete this waste entry.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleUndo(): Promise<void> {
    if (!undoToast || isSaving) return
    const pendingUndo = undoToast
    setUndoToast(null)
    setIsSaving(true)
    setError('')
    try {
      await pendingUndo.undo()
    } catch (undoError) {
      setError(undoError instanceof Error ? undoError.message : 'Could not undo this action.')
    } finally {
      setIsSaving(false)
    }
  }

  function toggleExpanded(inventoryItemId: number): void {
    setExpandedInventoryIds((current) => {
      const next = new Set(current)
      if (next.has(inventoryItemId)) next.delete(inventoryItemId)
      else next.add(inventoryItemId)
      return next
    })
  }

  function changeTab(tab: StockTab): void {
    setSelectedTab(tab)
    if (tab === 'waste' && filter === 'Low/To Expire') {
      setFilter('All')
    }
    setIsLoading(true)
    setError('')
  }

  return (
    <div className="pb-5 md:pb-10">
      <SearchActionBar
        value={search}
        onChange={setSearch}
        searchLabel={
          selectedTab === 'stock'
            ? 'Search stocks'
            : selectedTab === 'waste'
              ? 'Search waste'
              : 'Search add-ons'
        }
        placeholder={
          selectedTab === 'stock'
            ? 'Search Stocks...'
            : selectedTab === 'waste'
              ? 'Search Waste...'
              : 'Search Add-Ons...'
        }
        actionLabel={
          selectedTab === 'stock'
            ? 'Log Stock'
            : selectedTab === 'waste'
              ? 'Log Waste'
              : 'Add Add-On'
        }
        onActionClick={
          selectedTab === 'stock'
            ? openRestockDialog
            : selectedTab === 'waste'
              ? openWasteLogDialog
              : openAddOnDialog
        }
        actionDisabled={
          selectedTab === 'stock'
            ? isSaving
            : selectedTab === 'waste'
              ? inventory.length === 0
              : isSaving
        }
      />

      <div className="px-5 pt-2.5 md:mx-auto md:max-w-[1120px] md:px-8 md:pt-3 lg:px-10">
        <div
          role="tablist"
          aria-label="Inventory log type"
          className="grid h-[32px] grid-cols-3 rounded-[11px] bg-[#e8edeb] p-[3px] md:h-[36px]"
        >
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'stock'}
            onClick={() => changeTab('stock')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'stock' ? 'bg-white font-semibold text-[#17252f] shadow-sm' : 'font-medium text-[#667085]'
            }`}
          >
            Stock Log
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'waste'}
            onClick={() => changeTab('waste')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'waste' ? 'bg-white font-semibold text-[#17252f] shadow-sm' : 'font-medium text-[#667085]'
            }`}
          >
            Waste Log
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={selectedTab === 'addons'}
            onClick={() => changeTab('addons')}
            className={`rounded-[9px] text-[11px] md:text-xs ${
              selectedTab === 'addons' ? 'bg-white font-semibold text-[#17252f] shadow-sm' : 'font-medium text-[#667085]'
            }`}
          >
            Add-Ons
          </button>
        </div>

        {selectedTab !== 'addons' && (
          <div
            aria-label="Filter inventory"
            className="mt-2.5 flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:mt-3 md:gap-2"
          >
            {visibleFilters.map((stockFilter) => (
              <button
                key={stockFilter}
                type="button"
                aria-pressed={filter === stockFilter}
                onClick={() => setFilter(stockFilter)}
                className={`inline-flex min-w-fit flex-1 items-center justify-center whitespace-nowrap rounded-full border px-2.5 py-1 text-center text-[10px] leading-[14px] shadow-[0_1px_3px_rgba(54,36,36,0.06)] md:flex-none md:px-4 md:py-1.5 md:text-xs ${
                  filter === stockFilter
                    ? 'border-[#cf454b] bg-[#cf454b] font-medium text-white'
                    : 'border-[#e5e0e0] bg-white text-[#667085]'
                }`}
              >
                {stockFilter}
              </button>
            ))}
          </div>
        )}

        {error && (
          <p role="alert" className="mt-3 rounded-xl border border-[#fecaca] bg-white px-3 py-2 text-xs text-[#b42318]">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-3 rounded-xl border border-[#d4ebdc] bg-[#f2fbf5] px-3 py-2 text-xs text-[#16803c]">
            {notice}
          </p>
        )}

        {selectedTab === 'stock' ? (
          <>
            <div className="mb-2 mt-3 flex items-center justify-between gap-2 md:mb-3 md:mt-5">
              <h2 className="text-[14px] font-semibold text-[#17252f] md:text-base">
                Daily Stock Log
                <span className="ml-1 font-medium text-[#8b7b79]">({filteredInventory.length})</span>
              </h2>
              <span className="text-[10px] text-[#667085] md:text-xs">Freshly sourced items</span>
            </div>

            {isLoading ? (
              <p className="py-8 text-center text-xs text-[#667085]">Loading inventory…</p>
            ) : filteredInventory.length === 0 ? (
              <div className="mt-3 rounded-xl border border-[#e6e9e8] bg-white p-5 text-center text-xs text-[#667085]">
                No stock items match this view.
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
                {filteredInventory.map((item) => {
                  const isOutOfStock = item.quantity_available <= 0
                  const isLowStock = item.quantity_available <= item.reorder_level
                  const activeBatches = activeBatchesByInventoryId.get(item.inventory_item_id) ?? []
                  const oldestActiveBatch = activeBatches
                    .map(({ batch }) => batch)
                    .sort((first, second) => first.transaction_date.localeCompare(second.transaction_date))[0]
                  const itemRestocks = batchesByInventoryId.get(item.inventory_item_id) ?? []
                  const latestRestockBatch = itemRestocks.reduce<InventoryRestockBatch | null>(
                    (latest, batch) => !latest || batch.transaction_date > latest.transaction_date
                      ? batch
                      : latest,
                    null,
                  )
                  const stockDateValue = oldestActiveBatch?.transaction_date
                    ?? latestRestockBatch?.transaction_date
                  const stockDate = stockDateValue
                    ? parseSupabaseTimestampAsUtc(stockDateValue)
                    : null
                  const stockDateLabel = stockDate && Number.isFinite(stockDate.getTime())
                    ? formatManilaDate(stockDate).replace(/^([A-Z][a-z]{2})\. /, '$1 ')
                    : null
                  const nearestExpiry = activeBatches[0]?.expiry ?? null
                  const openingStock = item.opening_stock_remaining ?? 0
                  const visibleBatchCount = activeBatches.length + (openingStock > 0 ? 1 : 0)
                  const stockLabel = isOutOfStock
                    ? 'Out of Stock'
                    : isLowStock
                      ? 'Low Stock'
                      : 'In Stock'

                  return (
                    <article
                      key={item.inventory_item_id}
                      id={`stock-item-${item.inventory_item_id}`}
                      className={`min-h-[90px] rounded-[14px] border px-4 py-3 shadow-[0_2px_6px_rgba(0,0,0,0.06)] transition-colors duration-500 md:min-h-[100px] ${
                        highlightedInventoryId === item.inventory_item_id
                          ? 'border-[#cf454b] bg-[#fff8f8] ring-2 ring-[#f2d2d5]'
                          : 'border-[#e5e2e2] bg-white'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3 border-b border-[#ece8e8] pb-1.5">
                        <h3 className="text-[14px] font-bold leading-5 text-[#172b26]">
                          {item.item_name}
                          {stockDateLabel && (
                            <span className="ml-1 text-[10px] font-normal text-[#667085] md:text-[11px]">
                              ({stockDateLabel})
                            </span>
                          )}
                        </h3>
                        <div className="flex shrink-0 items-center gap-1">
                          <span className="pt-0.5 text-[11px] font-semibold md:text-xs">
                            {formatQuantity(item.quantity_available)} {item.unit}
                          </span>
                          <button
                            type="button"
                            aria-label={`Delete ${item.item_name}`}
                            title="Delete inventory item"
                            disabled={isSaving}
                            onClick={() => {
                              setInventoryToDelete(item)
                              setInventoryDeleteError('')
                              setError('')
                              setNotice('')
                            }}
                            className="grid size-7 place-items-center rounded-full text-[#98a2b3] transition-colors hover:text-[#cf454b] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
                          >
                            <Trash2 size={14} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <div className="mt-1.5 flex items-center justify-between">
                        <p className="text-[11.5px] text-[#667085]">
                          {item.category}
                          {item.category === 'Fresh Stems' && ' • Auto-deducted on confirm'}
                        </p>
                      </div>
                      <div className="mt-1 flex items-center justify-between">
                        <span
                          className={`rounded-full px-2 py-1 text-[8px] font-medium leading-[10px] md:text-[9px] ${
                            isOutOfStock
                              ? 'bg-[#fee2e2] text-[#b42318]'
                              : isLowStock
                                ? 'bg-[#fff1c2] text-[#b45309]'
                                : 'bg-[#dcfce7] text-[#16803c]'
                          }`}
                        >
                          {stockLabel}
                        </span>
                        {nearestExpiry ? (
                          <span
                            className={`text-[8px] md:text-[9px] ${
                              getExpiryTextColor(nearestExpiry.daysLeft)
                            }`}
                          >
                            {formatExpiry(nearestExpiry)}
                          </span>
                        ) : item.expires_in_days !== null ? (
                          <span
                            className={`text-[8px] md:text-[9px] ${
                              getExpiryTextColor(item.expires_in_days)
                            }`}
                          >
                            Expires in {item.expires_in_days} days
                          </span>
                        ) : null}
                      </div>
                      {visibleBatchCount > 0 && (
                      <div className="mt-2 border-t border-[#f1eeee] pt-1.5">
                        <button
                          type="button"
                          aria-expanded={expandedInventoryIds.has(item.inventory_item_id)}
                          onClick={() => toggleExpanded(item.inventory_item_id)}
                          className="flex w-full items-center justify-between py-1 text-left text-[10px] font-medium text-[#7b4a4b] md:text-[11px]"
                        >
                          <span>
                            Stock batches ({visibleBatchCount})
                          </span>
                          {expandedInventoryIds.has(item.inventory_item_id)
                            ? <ChevronUp size={14} aria-hidden="true" />
                            : <ChevronDown size={14} aria-hidden="true" />}
                        </button>
                        {expandedInventoryIds.has(item.inventory_item_id) && (
                          <div className="mt-1 overflow-hidden rounded-[10px] border border-[#ece8e8] bg-white">
                            {openingStock > 0 && (
                              <div className="flex items-center justify-between gap-3 border-b border-[#ece8e8] px-2.5 py-2">
                                <span className="min-w-0 text-[10px] font-medium text-[#493739]">
                                  Initial Stock · {formatQuantity(openingStock)} {item.unit}
                                </span>
                                <span className="shrink-0 text-[9px] text-[#8b7b79]">Starting stock</span>
                              </div>
                            )}
                            {activeBatches.map(({ batch, expiry }, index) => {
                              const addedAt = parseSupabaseTimestampAsUtc(batch.transaction_date)
                              const canDelete = batch.remaining_quantity === batch.quantity_changed
                              return (
                                <div
                                  key={batch.transaction_id}
                                  className={`flex items-center justify-between gap-2 border-b border-[#f0eeee] px-2.5 py-2 last:border-b-0 ${
                                    index === 0 ? 'bg-[#fcfafa]' : 'bg-white'
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                      <p className="text-[10px] font-semibold text-[#30272a]">
                                        {formatQuantity(batch.remaining_quantity)} {item.unit}
                                      </p>
                                      {index === 0 && (
                                        <span className="rounded-full bg-[#fff0f1] px-1.5 py-0.5 text-[8px] font-semibold text-[#a92f35]">
                                          Use First
                                        </span>
                                      )}
                                      {expiry && expiry.daysLeft < 0 && (
                                        <span className="rounded-full bg-[#fee2e2] px-1.5 py-0.5 text-[8px] font-medium text-[#b42318]">
                                          Expired
                                        </span>
                                      )}
                                      {expiry && expiry.daysLeft >= 0 && expiry.daysLeft <= 3 && (
                                        <span className="rounded-full bg-[#fff5d6] px-1.5 py-0.5 text-[8px] font-medium text-[#9a6500]">
                                          Expiring Soon
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-0.5 text-[9px] leading-4 text-[#7b7475]">
                                      Added {formatManilaDate(addedAt)}
                                      <span className="px-1">·</span>
                                      <span className={expiry && expiry.daysLeft <= 3 ? 'text-[#b42318]' : ''}>
                                        {expiry ? formatExpiry(expiry) : 'No expiry tracked'}
                                      </span>
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    aria-label={`Delete ${formatQuantity(batch.quantity_changed)} ${item.unit} restock for ${item.item_name} added ${formatManilaDate(addedAt)}`}
                                    title={canDelete
                                      ? 'Delete stock batch'
                                      : 'This batch has been partly used and cannot be deleted'}
                                    disabled={isSaving || !canDelete}
                                    onClick={() => void handleDeleteBatch(batch)}
                                    className="grid size-8 shrink-0 place-items-center rounded-full text-[#8f8586] transition-colors hover:bg-[#fff0f1] hover:text-[#a92f35] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-40"
                                  >
                                    <Trash2 size={14} aria-hidden="true" />
                                  </button>
                                </div>
                              )
                            })}
                          </div>
                        )}
                      </div>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </>
        ) : selectedTab === 'waste' ? (
          <>
            <div className="mb-2 mt-3 flex items-center justify-between gap-2 md:mb-3 md:mt-5">
              <h2 className="text-[14px] font-semibold text-[#17252f] md:text-base">
                Daily Waste Log
                <span className="ml-1 font-medium text-[#8b7b79]">({filteredWaste.length})</span>
              </h2>
              <span className="text-[10px] text-[#667085] md:text-xs">Wasted materials</span>
            </div>
            {isLoading ? (
              <p className="py-8 text-center text-xs text-[#667085]">Loading waste log…</p>
            ) : filteredWaste.length === 0 ? (
              <div className="mt-3 rounded-xl border border-[#e6e9e8] bg-white p-5 text-center text-xs text-[#667085]">
                No waste entries match this view.
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                {filteredWaste.map((entry) => (
                  <article
                    key={entry.waste_log_item_id}
                    className="min-h-[68px] rounded-[14px] border border-[#e5e2e2] bg-white px-4 py-3 shadow-[0_2px_6px_rgba(0,0,0,0.06)]"
                  >
                    <div className="flex items-start justify-between gap-3 border-b border-[#ece8e8] pb-1.5">
                      <h3 className="text-[14px] font-bold leading-5 text-[#172b26]">{entry.item_name}</h3>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="shrink-0 pt-0.5 text-[11px] font-semibold text-[#b42318] md:text-xs">
                          -{formatQuantity(entry.quantity_wasted)} {entry.unit}
                        </span>
                        <button
                          type="button"
                          aria-label={`Delete waste entry for ${entry.item_name}`}
                          title="Delete waste entry"
                          disabled={isSaving}
                          onClick={() => void handleDeleteWasteEntry(entry)}
                          className="grid size-8 place-items-center rounded-full text-[#b42318] transition-colors hover:bg-[#fee2e2] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
                      <p className="min-w-0 text-[10px] text-[#667085] md:text-[11px]">
                        <span className="font-medium text-[#52625d]">Reason:</span> {entry.waste_reason}
                      </p>
                      <p className="shrink-0 text-right text-[8px] text-[#667085] md:text-[9px]">
                        Logged {formatManilaDate(parseSupabaseTimestampAsUtc(entry.log_date))}
                      </p>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mb-2 mt-3 flex items-center justify-between gap-2 md:mb-3 md:mt-5">
              <h2 className="text-[14px] font-semibold text-[#17252f] md:text-base">
                Order Add-Ons
                <span className="ml-1 font-medium text-[#8b7b79]">({filteredAddOns.length})</span>
              </h2>
              <span className="text-[10px] text-[#667085] md:text-xs">Available on Add Order &amp; Order Form</span>
            </div>
            {isLoading ? (
              <p className="py-8 text-center text-xs text-[#667085]">Loading add-ons…</p>
            ) : filteredAddOns.length === 0 ? (
              <div className="mt-3 rounded-xl border border-[#e6e9e8] bg-white p-5 text-center text-xs text-[#667085]">
                No add-ons match this view.
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
                {filteredAddOns.map((addOn) => (
                  <article
                    key={addOn.add_on_id}
                    className="flex items-start justify-between gap-3 rounded-[14px] border border-[#e5e2e2] bg-white px-4 py-3 shadow-[0_2px_6px_rgba(0,0,0,0.06)]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-[14px] font-bold leading-5 text-[#172b26]">{addOn.name}</h3>
                        <span className="rounded-full bg-[#dcfce7] px-2 py-0.5 text-[10px] font-semibold text-[#16803c]">
                          +₱{addOn.price.toLocaleString('en-PH', { maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      {addOn.description && (
                        <p className="mt-1 text-xs leading-5 text-[#667085]">{addOn.description}</p>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label={`Remove ${addOn.name}`}
                      title="Remove add-on"
                      disabled={isSaving}
                      onClick={() => {
                        setAddOnToDelete(addOn)
                        setAddOnDeleteError('')
                        setError('')
                        setNotice('')
                      }}
                      className="grid size-8 shrink-0 place-items-center rounded-full text-[#98a2b3] transition-colors hover:bg-[#fff0f1] hover:text-[#cf454b] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                  </article>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {isRestockOpen && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#211b1b]/50 px-2 py-2 sm:px-5 sm:py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) setIsRestockOpen(false)
          }}
        >
          <form
            onSubmit={(event) => void handleRestock(event)}
            aria-labelledby="restock-title"
            aria-modal="true"
            role="dialog"
            className="flex h-[min(96dvh,880px)] w-full max-w-[410px] flex-col overflow-hidden rounded-[22px] border border-[#eee8e8] bg-white px-4 pb-4 pt-5 text-[#101828] shadow-[0_20px_60px_rgba(20,15,15,0.28)] sm:px-6 sm:pb-6 md:max-w-[520px]"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-[#e7e1df] pb-3">
              <h2 id="restock-title" className="text-base font-bold text-[#17392d]">Log Stock / Shipment</h2>
              <button
                type="button"
                aria-label="Close Log Stock"
                disabled={isSaving}
                onClick={() => setIsRestockOpen(false)}
                className="grid size-8 place-items-center rounded-full text-black hover:bg-[#f5f2f1] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <div className="mt-2 shrink-0">
              <label htmlFor="restock-item" className="mb-2 block text-xs text-[#667085]">
                Item (Flower or Material)
              </label>
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <select
                    id="restock-item"
                    value={selectedRestockItemId}
                    disabled={isSaving}
                    onChange={(event) => handleRestockItemSelection(event.target.value)}
                    className="w-full min-w-0 flex-1 appearance-none rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 pr-8 text-xs text-[#252525] focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
                  >
                    <option value="">Choose Item...</option>
                    {inventory.map((item) => (
                      <option key={item.inventory_item_id} value={item.inventory_item_id}>
                        {item.item_name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-black" />
                </div>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => handleRestockItemSelection('new')}
                  className="shrink-0 rounded-xl bg-[#fdeaea] px-3.5 py-2.5 text-xs font-medium text-[#b4232c] transition-colors hover:bg-[#fbd5d5] flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                >
                  New Item <span aria-hidden="true" className="text-base leading-none">+</span>
                </button>
              </div>
            </div>

            <div className="mt-4 min-h-0 flex-1 space-y-2.5 overflow-y-auto pb-2">
              {selectedRestockItemId === 'new' && (
                <section className="space-y-3 rounded-xl border border-[#d9d2d0] bg-white p-3.5 shadow-[0_2px_6px_rgba(54,36,36,0.06)]">
                  <h3 className="text-sm font-bold text-[#17392d]">New item details</h3>
                  <label className="block text-xs font-semibold text-[#344054]">
                    Name
                    <input
                      autoFocus
                      type="text"
                      maxLength={150}
                      required
                      value={newItemName}
                      onChange={(event) => setNewItemName(event.target.value)}
                      placeholder="Enter item name"
                      className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                    />
                  </label>

                  <div className="grid grid-cols-2 gap-3">
                    <label className="block text-xs font-semibold text-[#344054]">
                      Category
                      <select
                        required
                        value={newItemCategory}
                        onChange={(event) => {
                          const category = event.target.value === 'Materials' ? 'Materials' : 'Fresh Stems'
                          setNewItemCategory(category)
                          setNewItemUnit(category === 'Fresh Stems' ? 'stems' : 'pcs')
                          setNewItemReorderLevel(category === 'Fresh Stems' ? '10' : '5')
                        }}
                        className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                      >
                        <option value="Fresh Stems">Fresh Stems</option>
                        <option value="Materials">Materials</option>
                      </select>
                    </label>
                    <label className="block text-xs font-semibold text-[#344054]">
                      Unit
                      <input
                        type="text"
                        maxLength={20}
                        required
                        value={newItemUnit}
                        onChange={(event) => setNewItemUnit(event.target.value)}
                        placeholder="stems, pcs, rolls..."
                        className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                      />
                    </label>
                    <label className="block text-xs font-semibold text-[#344054]">
                      Low-stock level
                      <input
                        type="number"
                        min="0"
                        max="99999999.99"
                        step="0.01"
                        required
                        value={newItemReorderLevel}
                        onChange={(event) => setNewItemReorderLevel(event.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => void handleCreateRestockItem()}
                    className="w-full rounded-full border border-[#cf454b] py-2.5 text-xs font-semibold text-[#b9363e] transition-colors hover:bg-[#fff7f7] disabled:opacity-50"
                  >
                    {isSaving ? 'Creating…' : 'Create & Add Item'}
                  </button>
                </section>
              )}
              {stagedRestockItems.map((staged) => {
                const itemId = staged.item.inventory_item_id
                const recipes = recipeNamesByInventoryId[itemId] ?? []
                const numericQuantity = Number(staged.quantity) || 0
                return (
                  <article
                    key={itemId}
                    id={`restock-card-${itemId}`}
                    tabIndex={-1}
                    className="rounded-xl border border-[#d9d2d0] bg-white px-3.5 py-2.5 shadow-[0_2px_6px_rgba(54,36,36,0.06)] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
                  >
                    <div className="relative flex min-h-6 items-center justify-center">
                      <h3 className="px-8 text-center text-sm font-bold text-black">{staged.item.item_name}</h3>
                      <button
                        type="button"
                        aria-label={`Remove ${staged.item.item_name}`}
                        disabled={isSaving}
                        onClick={() => setStagedRestockItems((current) =>
                          current.filter((entry) => entry.item.inventory_item_id !== itemId))}
                        className="absolute right-0 top-0 grid size-7 place-items-center rounded-md border border-[#d6dbe2] text-[#667085] hover:bg-[#fff0f1] hover:text-[#a92f35] disabled:opacity-50"
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </div>
                    <div className="mt-2 flex gap-2 text-[10px] leading-[15px]">
                      <span className="shrink-0 font-semibold">Used In:</span>
                      <div className="min-w-0 text-[#4c4c4c]">
                        {recipes.length > 0
                          ? recipes.map((name) => <p key={name}>{name}</p>)
                          : <p>No linked recipes</p>}
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <div className="inline-flex h-8 items-center overflow-hidden rounded-full border border-[#e3ddda] text-xs">
                        <button
                          type="button"
                          aria-label={`Decrease ${staged.item.item_name} quantity`}
                          disabled={isSaving || numericQuantity <= 0}
                          onClick={() => setStagedRestockItems((current) => current.map((entry) => {
                            if (entry.item.inventory_item_id !== itemId) return entry
                            const next = Math.max(0, Math.round(((Number(entry.quantity) || 0) - 1) * 100) / 100)
                            return { ...entry, quantity: next > 0 ? String(next) : '' }
                          }))}
                          className="h-full px-2.5 text-[#252525] disabled:opacity-40"
                        >−</button>
                        <input
                          aria-label={`${staged.item.item_name} stock quantity`}
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          placeholder="0"
                          value={staged.quantity}
                          onChange={(event) => {
                            const rawValue = event.target.value
                            if (rawValue === '') {
                              setStagedRestockItems((current) => current.map((entry) =>
                                entry.item.inventory_item_id === itemId ? { ...entry, quantity: '' } : entry))
                              return
                            }
                            const parsed = Number(rawValue)
                            if (!Number.isFinite(parsed) || parsed < 0) return
                            setStagedRestockItems((current) => current.map((entry) =>
                              entry.item.inventory_item_id === itemId ? { ...entry, quantity: rawValue } : entry))
                          }}
                          className="w-11 appearance-none bg-transparent text-center text-sm text-[#252525] outline-none placeholder:text-[#98a2b3]"
                        />
                        <button
                          type="button"
                          aria-label={`Increase ${staged.item.item_name} quantity`}
                          disabled={isSaving}
                          onClick={() => setStagedRestockItems((current) => current.map((entry) => {
                            if (entry.item.inventory_item_id !== itemId) return entry
                            const next = Math.round(((Number(entry.quantity) || 0) + 1) * 100) / 100
                            return { ...entry, quantity: String(next) }
                          }))}
                          className="h-full px-2.5 text-[#252525]"
                        >+</button>
                      </div>
                    </div>
                    <div className={`mt-3 grid gap-2 ${staged.item.category === 'Fresh Stems' ? 'grid-cols-2' : 'grid-cols-1'}`}>
                      <label className="block text-[10px] font-semibold text-[#344054]">
                        Date received
                        <input
                          type="date"
                          required
                          max={formatDateInput(new Date())}
                          value={staged.receivedDate}
                          onChange={(event) => setStagedRestockItems((current) => current.map((entry) =>
                            entry.item.inventory_item_id === itemId
                              ? { ...entry, receivedDate: event.target.value }
                              : entry))}
                          className="mt-1 w-full rounded-lg border border-[#e5e0e0] bg-white px-2 py-1.5 text-[11px] font-normal text-[#252525] outline-none focus:border-[#cf454b]"
                        />
                      </label>
                      {staged.item.category === 'Fresh Stems' && (
                        <label className="block text-[10px] font-semibold text-[#344054]">
                          Expiry date
                          <input
                            type="date"
                            required
                            min={formatDateInput(new Date())}
                            value={staged.expiryDate}
                            onChange={(event) => setStagedRestockItems((current) => current.map((entry) =>
                              entry.item.inventory_item_id === itemId
                                ? { ...entry, expiryDate: event.target.value }
                                : entry))}
                            className="mt-1 w-full rounded-lg border border-[#e5e0e0] bg-white px-2 py-1.5 text-[11px] font-normal text-[#252525] outline-none focus:border-[#cf454b]"
                          />
                        </label>
                      )}
                    </div>
                    <label className="mt-2 block text-[10px] font-semibold text-[#344054]">
                      Unit cost per {staged.item.unit} 
                      <input
                        type="number"
                        min="0"
                        max="99999999.99"
                        step="0.01"
                        value={staged.unitCost}
                        onChange={(event) => setStagedRestockItems((current) => current.map((entry) =>
                          entry.item.inventory_item_id === itemId
                            ? { ...entry, unitCost: event.target.value }
                            : entry))}
                        className="mt-1 w-full rounded-lg border border-[#e5e0e0] bg-white px-2 py-1.5 text-[11px] font-normal text-[#252525] outline-none focus:border-[#cf454b]"
                      />
                    </label>
                  </article>
                )
              })}
            </div>

            {notice && <p role="status" className="mb-2 shrink-0 text-xs text-[#16803c]">{notice}</p>}
            {error && <p role="alert" className="mb-2 shrink-0 text-xs text-[#b42318]">{error}</p>}
            <footer className="shrink-0 border-t border-[#e7e1df] pt-2.5">
              <button
                type="submit"
                disabled={isSaving
                  || stagedRestockItems.length === 0
                  || stagedRestockItems.some((item) => !(Number(item.quantity) > 0))}
                className="w-full rounded-full bg-[#cf454b] py-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isSaving ? 'Saving…' : 'Log Stock'}
              </button>
            </footer>
          </form>

        </div>
      )}
      {isWasteLogOpen && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#211b1b]/50 px-2 py-2 sm:px-5 sm:py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) setIsWasteLogOpen(false)
          }}
        >
          <form
            onSubmit={(event) => void handleWasteLog(event)}
            aria-labelledby="waste-title"
            aria-modal="true"
            role="dialog"
            className="flex h-[min(96dvh,880px)] w-full max-w-[410px] flex-col overflow-hidden rounded-[22px] border border-[#eee8e8] bg-white px-4 pb-4 pt-5 text-[#101828] shadow-[0_20px_60px_rgba(20,15,15,0.28)] sm:px-6 sm:pb-6 md:max-w-[520px]"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-[#e7e1df] pb-3">
              <h2 id="waste-title" className="text-base font-bold text-[#17392d]">Log Waste</h2>
              <button
                type="button"
                aria-label="Close Log Waste"
                disabled={isSaving}
                onClick={() => setIsWasteLogOpen(false)}
                className="grid size-8 place-items-center rounded-full text-black hover:bg-[#f5f2f1] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <div className="mt-2 shrink-0">
              <label htmlFor="waste-item" className="mb-2 block text-xs text-[#667085]">
                Item (Flower or Material)
              </label>
              <div className="relative">
                <select
                  id="waste-item"
                  value=""
                  onChange={(event) => {
                    const source = wasteSources.find((candidate) => candidate.key === event.target.value)
                    if (source) stageWasteSource(source)
                  }}
                  className="w-full appearance-none rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 pr-8 text-xs text-[#252525] focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
                >
                  <option value="">Choose Item...</option>
                  {wasteSources.map((source) => {
                    const stockDate = source.isOpeningStock || !source.transactionDate
                      ? 'Opening Stock'
                      : formatManilaDate(parseSupabaseTimestampAsUtc(source.transactionDate))
                    return (
                      <option key={source.key} value={source.key}>
                        {source.item.item_name} · {stockDate} · {formatQuantity(source.remainingQuantity)} {source.item.unit}
                      </option>
                    )
                  })}
                </select>
                <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-black" />
              </div>
            </div>

            <div className="mt-4 min-h-0 flex-1 space-y-2.5 overflow-y-auto pb-2">
              {stagedWasteItems.map((staged) => (
                <article
                  key={staged.key}
                  id={`waste-card-${staged.key}`}
                  tabIndex={-1}
                  className="rounded-xl border border-[#d9d2d0] bg-white px-3.5 py-2.5 shadow-[0_2px_6px_rgba(54,36,36,0.06)] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
                >
                  <div className="relative flex min-h-6 items-center justify-center">
                    <h3 className="px-8 text-center text-sm font-bold text-black">{staged.item.item_name}</h3>
                    <button
                      type="button"
                      aria-label={`Remove ${staged.item.item_name} waste batch`}
                      disabled={isSaving}
                      onClick={() => setStagedWasteItems((current) =>
                        current.filter((entry) => entry.key !== staged.key))}
                      className="absolute right-0 top-0 grid size-7 place-items-center rounded-md border border-[#d6dbe2] text-[#667085] hover:bg-[#fff0f1] hover:text-[#a92f35] disabled:opacity-50"
                    >
                      <Trash2 size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <label className="mt-2 flex items-center justify-center gap-2 text-[10px] font-semibold text-black">
                    Reason:
                    <input
                      type="text"
                      maxLength={4000}
                      placeholder="Input reason..."
                      value={staged.reason}
                      onChange={(event) => setStagedWasteItems((current) => current.map((entry) =>
                        entry.key === staged.key ? { ...entry, reason: event.target.value } : entry))}
                      className="w-36 border-b border-[#d2d4d8] bg-[#f0f1f3] px-1 py-1 font-normal outline-none focus:border-[#cf454b]"
                    />
                  </label>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <div className="inline-flex h-8 items-center overflow-hidden rounded-full border border-[#e3ddda] text-xs">
                      <button
                        type="button"
                        aria-label={`Decrease ${staged.item.item_name} waste quantity`}
                        disabled={isSaving || staged.quantity <= 0}
                        onClick={() => setStagedWasteItems((current) => current.map((entry) =>
                          entry.key === staged.key
                            ? { ...entry, quantity: Math.max(0, Math.round((entry.quantity - 1) * 100) / 100) }
                            : entry))}
                        className="h-full px-2.5 text-[#252525] disabled:opacity-40"
                      >−</button>
                      <input
                        aria-label={`${staged.item.item_name} waste quantity`}
                        type="number"
                        min="0"
                        max={staged.remainingQuantity}
                        step="0.01"
                        value={staged.quantity}
                        onChange={(event) => {
                          const quantity = Math.min(
                            staged.remainingQuantity,
                            Math.max(0, Number(event.target.value) || 0),
                          )
                          setStagedWasteItems((current) => current.map((entry) =>
                            entry.key === staged.key ? { ...entry, quantity } : entry))
                        }}
                        className="w-9 appearance-none bg-transparent text-center text-sm text-[#667085] outline-none"
                      />
                      <button
                        type="button"
                        aria-label={`Increase ${staged.item.item_name} waste quantity`}
                        disabled={isSaving || staged.quantity >= staged.remainingQuantity}
                        onClick={() => setStagedWasteItems((current) => current.map((entry) =>
                          entry.key === staged.key
                            ? { ...entry, quantity: Math.min(entry.remainingQuantity, Math.round((entry.quantity + 1) * 100) / 100) }
                            : entry))}
                        className="h-full px-2.5 text-[#252525] disabled:opacity-40"
                      >+</button>
                    </div>
                    <span className="text-right text-[10px] text-black">
                      Stock Log: {staged.isOpeningStock || !staged.transactionDate
                        ? 'Opening Stock'
                        : formatManilaDate(parseSupabaseTimestampAsUtc(staged.transactionDate))}
                    </span>
                  </div>
                </article>
              ))}
            </div>

            {error && <p role="alert" className="mb-2 shrink-0 text-xs text-[#b42318]">{error}</p>}
            <footer className="shrink-0 border-t border-[#e7e1df] pt-2.5">
              <button
                type="submit"
                disabled={isSaving || stagedWasteItems.length === 0
                  || stagedWasteItems.some((item) => item.quantity <= 0 || !item.reason.trim())}
                className="w-full rounded-full bg-[#cf454b] py-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:cursor-not-allowed disabled:opacity-55"
              >
                {isSaving ? 'Saving…' : 'Add Waste'}
              </button>
            </footer>
          </form>
        </div>
      )}
      {inventoryToDelete && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-[#211b1b]/50 px-4 py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) {
              setInventoryToDelete(null)
              setInventoryDeleteError('')
            }
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-inventory-title"
            className="w-full max-w-sm rounded-[20px] border border-[#eee8e8] bg-white p-5 text-[#17392d] shadow-[0_20px_60px_rgba(20,15,15,0.28)]"
          >
            <h2 id="delete-inventory-title" className="text-sm font-bold">
              Delete inventory item?
            </h2>
            <p className="mt-2 text-xs leading-5 text-[#667085]">
              {`Delete "${inventoryToDelete.item_name}"? Only unused items with 0 stock can be permanently deleted.`}
            </p>
            {inventoryDeleteError && (
              <p role="alert" className="mt-3 text-xs leading-5 text-[#b42318]">
                {inventoryDeleteError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setInventoryToDelete(null)
                  setInventoryDeleteError('')
                }}
                className="rounded-full border border-[#e5e0e0] px-4 py-2 text-xs font-medium text-[#667085] hover:bg-[#fbf7f7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleDeleteInventoryItem()}
                className="rounded-full bg-[#cf454b] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </section>
        </div>
      )}
      {isAddOnModalOpen && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#211b1b]/50 px-4 py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) {
              setIsAddOnModalOpen(false)
              setAddOnFormError('')
            }
          }}
        >
          <form
            onSubmit={(event) => void handleCreateAddOn(event)}
            aria-labelledby="add-addon-title"
            aria-modal="true"
            role="dialog"
            className="w-full max-w-[420px] rounded-[22px] border border-[#eee8e8] bg-white px-5 pb-5 pt-5 text-[#101828] shadow-[0_20px_60px_rgba(20,15,15,0.28)] sm:px-6 sm:pb-6"
          >
            <header className="flex items-center justify-between border-b border-[#e7e1df] pb-3">
              <h2 id="add-addon-title" className="text-base font-bold text-[#17392d]">
                Add Order Add-On
              </h2>
              <button
                type="button"
                aria-label="Close Add Add-On"
                disabled={isSaving}
                onClick={() => {
                  setIsAddOnModalOpen(false)
                  setAddOnFormError('')
                }}
                className="grid size-8 place-items-center rounded-full text-black hover:bg-[#f5f2f1] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
              >
                <X size={20} aria-hidden="true" />
              </button>
            </header>

            <div className="mt-4 space-y-3">
              <label className="block text-xs font-semibold text-[#344054]">
                Add-on name
                <input
                  autoFocus
                  type="text"
                  required
                  maxLength={150}
                  value={addOnName}
                  onChange={(event) => setAddOnName(event.target.value)}
                  placeholder="e.g. Ferrero Chocolates, Mini Teddy Bear"
                  className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                />
              </label>

              <label className="block text-xs font-semibold text-[#344054]">
                Price (₱)
                <input
                  type="number"
                  required
                  min="0"
                  max="99999999.99"
                  step="0.01"
                  value={addOnPrice}
                  onChange={(event) => setAddOnPrice(event.target.value)}
                  placeholder="0.00"
                  className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                />
              </label>

              <label className="block text-xs font-semibold text-[#344054]">
                Description (optional)
                <input
                  type="text"
                  maxLength={250}
                  value={addOnDescription}
                  onChange={(event) => setAddOnDescription(event.target.value)}
                  placeholder="Short note shown in Stocks"
                  className="mt-1.5 w-full rounded-xl border border-[#e5e0e0] bg-white px-3 py-2.5 text-sm font-normal text-[#252525] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
                />
              </label>
            </div>

            {addOnFormError && (
              <p role="alert" className="mt-3 rounded-xl bg-[#fff7f5] px-3 py-2 text-xs text-[#b42318]">
                {addOnFormError}
              </p>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setIsAddOnModalOpen(false)
                  setAddOnFormError('')
                }}
                className="rounded-full border border-[#e5e0e0] px-4 py-2 text-xs font-medium text-[#667085] hover:bg-[#fbf7f7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="rounded-full bg-[#cf454b] px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Saving…' : 'Save Add-On'}
              </button>
            </div>
          </form>
        </div>
      )}
      {addOnToDelete && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-[#211b1b]/50 px-4 py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) {
              setAddOnToDelete(null)
              setAddOnDeleteError('')
            }
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-addon-title"
            className="w-full max-w-sm rounded-[20px] border border-[#eee8e8] bg-white p-5 text-[#17392d] shadow-[0_20px_60px_rgba(20,15,15,0.28)]"
          >
            <h2 id="delete-addon-title" className="text-sm font-bold">
              Remove add-on?
            </h2>
            <p className="mt-2 text-xs leading-5 text-[#667085]">
              {`Remove "${addOnToDelete.name}" from order add-ons? Past orders keep their saved add-on details.`}
            </p>
            {addOnDeleteError && (
              <p role="alert" className="mt-3 text-xs leading-5 text-[#b42318]">
                {addOnDeleteError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setAddOnToDelete(null)
                  setAddOnDeleteError('')
                }}
                className="rounded-full border border-[#e5e0e0] px-4 py-2 text-xs font-medium text-[#667085] hover:bg-[#fbf7f7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleDeleteAddOn()}
                className="rounded-full bg-[#cf454b] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Removing…' : 'Remove'}
              </button>
            </div>
          </section>
        </div>
      )}
      {undoToast && (
        <div
          key={undoToast.id}
          role="status"
          className="fixed inset-x-4 bottom-24 z-50 mx-auto flex max-w-md items-center justify-between gap-4 rounded-2xl bg-[#30272a] px-4 py-3 text-white shadow-[0_8px_30px_rgba(30,20,20,0.28)] md:bottom-6"
        >
          <span className="min-w-0 text-xs leading-5">{undoToast.message}</span>
          <button
            type="button"
            onClick={() => void handleUndo()}
            disabled={isSaving}
            className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold text-[#ffd9dc] hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-50"
          >
            Undo
          </button>
        </div>
      )}
    </div>
  )
}

export default StocksPage