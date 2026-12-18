export interface PublicMaterialStock {
  inventory_item_id: number
  item_name: string
  quantity_required: number
  quantity_available?: number | null
}

export interface PublicProductStockLike {
  product_id: number
  product_name: string
  can_make: number | null
  materials: PublicMaterialStock[]
}

export function normalizePhilippineMobile(raw: string): string {
  const digits = raw.replace(/\D/g, '')
  if (digits.startsWith('639') && digits.length >= 12) {
    return `0${digits.slice(2)}`.slice(0, 11)
  }
  if (digits.startsWith('639') && digits.length > 3) {
    return `0${digits.slice(2)}`.slice(0, 11)
  }
  return digits.slice(0, 11)
}

export function isValidPhilippineMobile(value: string): boolean {
  return /^09\d{9}$/.test(value.trim())
}

export function sortPublicProductsForPicker<T extends PublicProductStockLike>(
  products: T[],
): T[] {
  return [...products].sort((first, second) => {
    const firstInStock = first.can_make === null || first.can_make > 0 ? 1 : 0
    const secondInStock = second.can_make === null || second.can_make > 0 ? 1 : 0
    if (firstInStock !== secondInStock) {
      return secondInStock - firstInStock
    }
    return first.product_name.localeCompare(second.product_name)
  })
}

export function getPublicCommittedInventory(
  products: PublicProductStockLike[],
  quantities: Record<number, number>,
  excludeProductId?: number,
): Map<number, number> {
  const committed = new Map<number, number>()
  const productById = new Map(products.map((product) => [product.product_id, product]))

  for (const [rawProductId, quantity] of Object.entries(quantities)) {
    const productId = Number(rawProductId)
    if (productId === excludeProductId || !Number.isFinite(quantity) || quantity <= 0) {
      continue
    }
    const product = productById.get(productId)
    if (!product) continue
    for (const material of product.materials) {
      committed.set(
        material.inventory_item_id,
        (committed.get(material.inventory_item_id) ?? 0)
          + material.quantity_required * quantity,
      )
    }
  }

  return committed
}

export function getPublicAdditionalCanMake(
  product: PublicProductStockLike,
  committedByInventoryId: Map<number, number>,
  selectedQty = 0,
): number {
  if (product.can_make === 0) return 0

  if (
    product.materials.length > 0
    && product.materials.every(
      (material) =>
        typeof material.quantity_available === 'number'
        && Number.isFinite(material.quantity_available),
    )
  ) {
    return Math.max(
      0,
      Math.min(
        ...product.materials.map((material) => {
          const remainingAvailable = Math.max(
            0,
            (material.quantity_available as number)
              - (committedByInventoryId.get(material.inventory_item_id) ?? 0),
          )
          return Math.floor((remainingAvailable + 1e-9) / material.quantity_required)
        }),
      ),
    )
  }

  if (product.can_make !== null) {
    return Math.max(0, product.can_make - selectedQty)
  }

  return Math.max(0, 99 - selectedQty)
}

export function getPublicMaxQuantityForProduct(
  product: PublicProductStockLike,
  products: PublicProductStockLike[],
  quantities: Record<number, number>,
): number {
  if (product.can_make === 0) return 0
  const committedElsewhere = getPublicCommittedInventory(
    products,
    quantities,
    product.product_id,
  )
  return Math.min(99, getPublicAdditionalCanMake(product, committedElsewhere, 0))
}

export function hasPublicSelectionStockShortage(
  products: PublicProductStockLike[],
  quantities: Record<number, number>,
): boolean {
  const requiredByInventoryId = new Map<number, number>()
  const availableByInventoryId = new Map<number, number>()

  for (const product of products) {
    const qty = quantities[product.product_id] ?? 0
    if (!Number.isFinite(qty) || qty <= 0) continue

    if (product.can_make !== null && qty > product.can_make) {
      return true
    }

    for (const material of product.materials) {
      requiredByInventoryId.set(
        material.inventory_item_id,
        (requiredByInventoryId.get(material.inventory_item_id) ?? 0)
          + material.quantity_required * qty,
      )
      if (
        typeof material.quantity_available === 'number'
        && Number.isFinite(material.quantity_available)
      ) {
        availableByInventoryId.set(material.inventory_item_id, material.quantity_available)
      }
    }
  }

  for (const [inventoryItemId, required] of requiredByInventoryId) {
    const available = availableByInventoryId.get(inventoryItemId)
    if (available !== undefined && required > available + 1e-9) {
      return true
    }
  }

  return false
}
