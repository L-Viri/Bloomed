import type { RecipeRecord } from '../services/flowerShopService'

export interface SelectedRecipeItem {
  recipe: RecipeRecord
  quantity: number
}

export interface AggregatedMaterialUsage {
  inventory_item_id: number
  item_name: string
  unit: string
  quantity_required: number
  quantity_available: number
  shortage: number
}

/**
 * Sums required material quantities across all selected bouquets and flags any stock shortages.
 */
export function aggregateSelectedMaterials(
  selectedItems: SelectedRecipeItem[],
): AggregatedMaterialUsage[] {
  const byInventoryId = new Map<number, AggregatedMaterialUsage>()

  for (const { recipe, quantity } of selectedItems) {
    if (!Number.isFinite(quantity) || quantity <= 0) continue
    for (const material of recipe.materials) {
      const existing = byInventoryId.get(material.inventory_item_id)
      const nextRequired = Math.round(
        ((existing?.quantity_required ?? 0) + material.quantity_required * quantity) * 100,
      ) / 100
      const available = existing?.quantity_available ?? material.quantity_available
      byInventoryId.set(material.inventory_item_id, {
        inventory_item_id: material.inventory_item_id,
        item_name: material.item_name,
        unit: material.unit,
        quantity_required: nextRequired,
        quantity_available: available,
        shortage: Math.max(0, Math.round((nextRequired - available) * 100) / 100),
      })
    }
  }

  return [...byInventoryId.values()]
}

/**
 * Builds a map of inventory_item_id -> total units committed to the provided selections.
 */
export function getCommittedInventoryMap(
  recipes: RecipeRecord[],
  selectedQuantities: Record<number, number>,
  excludeProductId?: number,
): Map<number, number> {
  const committed = new Map<number, number>()
  const recipeById = new Map(recipes.map((recipe) => [recipe.product.product_id, recipe]))

  for (const [rawProductId, quantity] of Object.entries(selectedQuantities)) {
    const productId = Number(rawProductId)
    if (productId === excludeProductId || !Number.isFinite(quantity) || quantity <= 0) continue
    const recipe = recipeById.get(productId)
    if (!recipe) continue
    for (const material of recipe.materials) {
      committed.set(
        material.inventory_item_id,
        (committed.get(material.inventory_item_id) ?? 0) + material.quantity_required * quantity,
      )
    }
  }

  return committed
}

/**
 * Returns how many additional units of a recipe can be made given already-committed inventory.
 */
export function getAdditionalCanMake(
  recipe: RecipeRecord,
  committedByInventoryId: Map<number, number>,
): number {
  if (recipe.materials.length === 0) return 0
  return Math.max(
    0,
    Math.min(
      ...recipe.materials.map((material) => {
        const remainingAvailable = Math.max(
          0,
          material.quantity_available - (committedByInventoryId.get(material.inventory_item_id) ?? 0),
        )
        return Math.floor((remainingAvailable + 1e-9) / material.quantity_required)
      }),
    ),
  )
}

/**
 * Returns the maximum total quantity allowed for a recipe given materials committed to other selected recipes.
 */
export function getMaxQuantityForRecipe(
  recipe: RecipeRecord,
  recipes: RecipeRecord[],
  selectedQuantities: Record<number, number>,
): number {
  const committedElsewhere = getCommittedInventoryMap(
    recipes,
    selectedQuantities,
    recipe.product.product_id,
  )
  return getAdditionalCanMake(recipe, committedElsewhere)
}

/**
 * Sorts in-stock recipes first, then out-of-stock recipes, alphabetically within each group.
 */
export function sortRecipesForOrderPicker(recipes: RecipeRecord[]): RecipeRecord[] {
  return [...recipes].sort((first, second) => {
    const firstInStock = first.can_make > 0 && first.materials.length > 0 ? 1 : 0
    const secondInStock = second.can_make > 0 && second.materials.length > 0 ? 1 : 0
    if (firstInStock !== secondInStock) {
      return secondInStock - firstInStock
    }
    return first.product.product_name.localeCompare(second.product.product_name)
  })
}
