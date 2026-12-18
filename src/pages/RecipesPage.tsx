import { Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import RecipeThumbnail from '../components/RecipeThumbnail'
import SearchActionBar from '../components/SearchActionBar'
import { validateRecipeImageFile } from '../utils/securityValidation'
import {
  deleteRecipe,
  getRecipeInventoryOptions,
  getRecipes,
  saveRecipe,
  uploadRecipeImage,
  type InventoryListItem,
  type RecipeInput,
  type RecipeMaterialInput,
  type RecipeRecord,
} from '../services/flowerShopService'

type RecipeFilter = 'All' | 'Bouquets' | 'Wraps' | 'Stock Ready'

const recipeFilters: RecipeFilter[] = ['All', 'Bouquets', 'Wraps', 'Stock Ready']

interface RecipeFormDialogProps {
  recipe: RecipeRecord | null
  inventory: InventoryListItem[]
  error: string
  isSaving: boolean
  onClose: () => void
  onSave: (input: RecipeInput, photo: File | null) => void
  onDelete: () => void
}

function RecipeFormDialog({
  recipe,
  inventory,
  error,
  isSaving,
  onClose,
  onSave,
  onDelete,
}: RecipeFormDialogProps) {
  const [name, setName] = useState(recipe?.product.product_name ?? '')
  const [type, setType] = useState(recipe?.product.product_type ?? 'Bouquet')
  const [price, setPrice] = useState(
    recipe ? String(recipe.product.selling_price) : '',
  )
  const [description, setDescription] = useState(recipe?.product.product_desc ?? '')
  const [imageUrl, setImageUrl] = useState(recipe?.product.image_url ?? null)
  const [photo, setPhoto] = useState<File | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [photoError, setPhotoError] = useState('')
  const [materials, setMaterials] = useState<RecipeMaterialInput[]>(
    recipe?.materials.map((material) => ({
      inventory_item_id: material.inventory_item_id,
      quantity_required: material.quantity_required,
    })) ?? [
      {
        inventory_item_id: inventory[0]?.inventory_item_id ?? 0,
        quantity_required: 1,
      },
    ],
  )
  const [confirmDelete, setConfirmDelete] = useState(false)

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  function updateMaterial(
    index: number,
    changes: Partial<RecipeMaterialInput>,
  ): void {
    setMaterials((current) => current.map((material, materialIndex) => (
      materialIndex === index ? { ...material, ...changes } : material
    )))
  }

  function submitForm(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    onSave({
      product_name: name,
      product_type: type,
      selling_price: Number(price),
      product_desc: description,
      image_url: imageUrl,
      materials,
    }, photo)
  }

  return (
    <div
      className="fixed inset-0 z-20 flex items-center justify-center bg-[#371e20]/35 px-4 py-6"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSaving) onClose()
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="recipe-dialog-title"
        onSubmit={submitForm}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-[22px] border border-[#eee8e8] bg-white p-5 text-[#17392d] shadow-[0_20px_60px_rgba(54,36,36,0.2)] md:max-w-lg md:p-6"
      >
        <h2 id="recipe-dialog-title" className="text-base font-semibold">
          {recipe ? 'Edit Recipe' : 'Add Recipe'}
        </h2>
        <p className="mt-1 text-xs text-[#667085]">
          Define the flowers and materials needed to make one product.
        </p>

        <label htmlFor="recipe-name" className="mt-4 block text-xs font-medium">
          Recipe name
        </label>
        <input
          id="recipe-name"
          value={name}
          maxLength={150}
          onChange={(event) => setName(event.target.value)}
          required
          className="mt-1 w-full rounded-lg border border-[#e5e0e0] px-3 py-2 text-sm focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
        />

        <div className="mt-3 grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="recipe-type" className="block text-xs font-medium">
              Type
            </label>
            <select
              id="recipe-type"
              value={type}
              onChange={(event) => setType(event.target.value)}
              className="mt-1 w-full rounded-lg border border-[#e5e0e0] bg-white px-3 py-2 text-sm focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
            >
              <option value="Bouquet">Bouquet</option>
              <option value="Wrap">Wrap</option>
            </select>
          </div>
          <div>
            <label htmlFor="recipe-price" className="block text-xs font-medium">
              Selling price (₱)
            </label>
            <input
              id="recipe-price"
              type="number"
              min="0"
              step="0.01"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              required
              className="mt-1 w-full rounded-lg border border-[#e5e0e0] px-3 py-2 text-sm focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
            />
          </div>
        </div>

        <label htmlFor="recipe-description" className="mt-3 block text-xs font-medium">
          Description
        </label>
        <textarea
          id="recipe-description"
          value={description}
          maxLength={550}
          rows={2}
          onChange={(event) => setDescription(event.target.value)}
          className="mt-1 w-full resize-y rounded-lg border border-[#e5e0e0] px-3 py-2 text-sm focus:border-[#cf454b] focus:outline-none focus:ring-2 focus:ring-[#f7dadd]"
        />

        <div className="mt-4">
          <p className="text-xs font-medium">Photo (optional)</p>
          <div className="mt-2 flex items-center gap-3">
            <RecipeThumbnail imageUrl={previewUrl ?? imageUrl} name="Recipe photo preview" />
            <div className="flex flex-wrap gap-3">
              <label htmlFor="recipe-photo" className="cursor-pointer text-xs font-medium text-[#bd3f45]">
                {photo || imageUrl ? 'Change photo' : 'Choose photo'}
              </label>
              <input
                id="recipe-photo"
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={isSaving}
                className="sr-only"
                onChange={(event) => {
                  const selected = event.target.files?.[0]
                  if (selected) {
                    const validation = validateRecipeImageFile(selected)
                    if (!validation.ok) {
                      setPhotoError(validation.error)
                    } else {
                      setPhotoError('')
                      setPhoto(selected)
                      setPreviewUrl(URL.createObjectURL(selected))
                    }
                  }
                  event.target.value = ''
                }}
              />
              {(photo || imageUrl) && (
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => {
                    setPhotoError('')
                    setPhoto(null)
                    setPreviewUrl(null)
                    setImageUrl(null)
                  }}
                  className="text-xs text-[#667085] disabled:opacity-50"
                >
                  Remove photo
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between">
          <h3 className="text-xs font-semibold">Flowers &amp; materials</h3>
          <button
            type="button"
            onClick={() => setMaterials((current) => [
              ...current,
              {
                inventory_item_id: inventory.find((item) => !current.some(
                  (material) => material.inventory_item_id === item.inventory_item_id,
                ))?.inventory_item_id ?? inventory[0]?.inventory_item_id ?? 0,
                quantity_required: 1,
              },
            ])}
            className="text-xs font-medium text-[#bd3f45]"
          >
            + Add material
          </button>
        </div>

        <div className="mt-2 space-y-2">
          {materials.map((material, index) => (
            <div key={`${index}-${material.inventory_item_id}`} className="flex gap-2">
              <select
                aria-label={`Material ${index + 1}`}
                value={material.inventory_item_id}
                onChange={(event) => updateMaterial(index, {
                  inventory_item_id: Number(event.target.value),
                })}
                required
                className="min-w-0 flex-1 rounded-lg border border-[#e5e0e0] bg-white px-2 py-2 text-xs focus:border-[#cf454b] focus:outline-none"
              >
                {inventory.map((item) => (
                  <option key={item.inventory_item_id} value={item.inventory_item_id}>
                    {item.item_name} ({item.unit})
                  </option>
                ))}
              </select>
              <input
                aria-label={`Quantity for material ${index + 1}`}
                type="number"
                min="0.01"
                step="0.01"
                value={material.quantity_required}
                onChange={(event) => updateMaterial(index, {
                  quantity_required: Number(event.target.value),
                })}
                required
                className="w-[82px] rounded-lg border border-[#e5e0e0] px-2 py-2 text-xs focus:border-[#cf454b] focus:outline-none"
              />
              <button
                type="button"
                aria-label={`Remove material ${index + 1}`}
                disabled={materials.length === 1}
                onClick={() => setMaterials((current) => current.filter(
                  (_, materialIndex) => materialIndex !== index,
                ))}
                className="px-1 text-lg leading-none text-[#98a2b3] disabled:opacity-30"
              >
                ×
              </button>
            </div>
          ))}
        </div>

        {(photoError || error) && (
          <p role="alert" className="mt-3 text-xs text-[#b42318]">
            {photoError || error}
          </p>
        )}

        {confirmDelete ? (
          <div className="mt-4 rounded-xl bg-[#fff4f2] p-3">
            <p className="text-xs text-[#b42318]">
              Archive this recipe? Existing orders will keep their product history.
            </p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="flex-1 rounded-lg border border-[#e5c7c3] py-2 text-xs"
              >
                Keep Recipe
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={onDelete}
                className="flex-1 rounded-lg bg-[#b42318] py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                Archive
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 flex gap-2">
            {recipe && (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={isSaving}
                className="rounded-xl border border-[#e5c7c3] px-3 py-2.5 text-xs font-medium text-[#b42318] disabled:opacity-50"
              >
                Delete
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              disabled={isSaving}
              className="flex-1 rounded-xl border border-[#e5e0e0] py-2.5 text-sm text-[#667085] transition-colors hover:bg-[#fbf7f7] disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSaving || inventory.length === 0}
              className="flex-1 rounded-xl bg-[#cf454b] py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50"
            >
              {isSaving ? 'Saving…' : 'Save Recipe'}
            </button>
          </div>
        )}
      </form>
    </div>
  )
}

function recipeCategory(recipe: RecipeRecord): 'Bouquets' | 'Wraps' {
  return recipe.product.product_type.toLowerCase().includes('wrap')
    ? 'Wraps'
    : 'Bouquets'
}

function RecipesPage() {
  const [recipes, setRecipes] = useState<RecipeRecord[]>([])
  const [inventory, setInventory] = useState<InventoryListItem[]>([])
  const [filter, setFilter] = useState<RecipeFilter>('All')
  const [search, setSearch] = useState('')
  const [editingRecipe, setEditingRecipe] = useState<RecipeRecord | null>(null)
  const [recipeToDelete, setRecipeToDelete] = useState<RecipeRecord | null>(null)
  const [recipeDeleteError, setRecipeDeleteError] = useState('')
  const [isAddingRecipe, setIsAddingRecipe] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([getRecipes(), getRecipeInventoryOptions()])
      .then(([loadedRecipes, loadedInventory]) => {
        if (active) {
          setRecipes(loadedRecipes)
          setInventory(loadedInventory)
          setError('')
          setIsLoading(false)
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Could not load recipes.')
          setIsLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [reloadKey])

  const visibleRecipes = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()
    return recipes.filter((recipe) => {
      const category = recipeCategory(recipe)
      const matchesFilter = filter === 'All'
        || (filter === 'Stock Ready' && recipe.can_make > 0)
        || (filter !== 'Stock Ready' && category === filter)
      const materialNames = recipe.materials.map((material) => material.item_name).join(' ')
      const matchesSearch = !normalizedSearch
        || `${recipe.product.product_name} ${materialNames}`.toLowerCase().includes(normalizedSearch)
      return matchesFilter && matchesSearch
    })
  }, [filter, recipes, search])

  async function refreshRecipes(): Promise<void> {
    const loadedRecipes = await getRecipes()
    setRecipes(loadedRecipes)
  }

  async function handleSaveRecipe(input: RecipeInput, photo: File | null): Promise<void> {
    setIsSaving(true)
    setDialogError('')
    setNotice('')
    try {
      const imageUrl = photo ? await uploadRecipeImage(photo) : input.image_url
      await saveRecipe(editingRecipe?.product.product_id ?? null, { ...input, image_url: imageUrl })
      await refreshRecipes()
      setIsAddingRecipe(false)
      setEditingRecipe(null)
      setNotice('Recipe saved.')
    } catch (saveError) {
      setDialogError(saveError instanceof Error ? saveError.message : 'Could not save this recipe.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleDeleteRecipe(): Promise<void> {
    if (!editingRecipe) return

    setIsSaving(true)
    setDialogError('')
    setNotice('')
    try {
      await deleteRecipe(editingRecipe.product.product_id)
      await refreshRecipes()
      setEditingRecipe(null)
      setNotice('Recipe archived.')
    } catch (deleteError) {
      setDialogError(deleteError instanceof Error ? deleteError.message : 'Could not archive this recipe.')
    } finally {
      setIsSaving(false)
    }
  }

  async function handleArchiveRecipeFromCard(): Promise<void> {
    if (!recipeToDelete) return

    setIsSaving(true)
    setRecipeDeleteError('')
    setNotice('')
    try {
      await deleteRecipe(recipeToDelete.product.product_id)
      setRecipes((current) => current.filter(
        (recipe) => recipe.product.product_id !== recipeToDelete.product.product_id,
      ))
      setRecipeToDelete(null)
      setNotice(`"${recipeToDelete.product.product_name}" removed from active recipes.`)
    } catch (deleteError) {
      setRecipeDeleteError(deleteError instanceof Error
        ? deleteError.message
        : 'Could not remove this recipe.')
    } finally {
      setIsSaving(false)
    }
  }

  function closeDialog(): void {
    if (isSaving) return
    setIsAddingRecipe(false)
    setEditingRecipe(null)
    setDialogError('')
  }

  return (
    <div className="pb-5 md:pb-10">
      <SearchActionBar
        value={search}
        onChange={setSearch}
        searchLabel="Search recipes"
        placeholder="Search Recipes..."
        actionLabel="Add Recipe"
        onActionClick={() => {
          setDialogError('')
          setNotice('')
          setIsAddingRecipe(true)
        }}
      />

      <div className="px-5 pt-2.5 md:mx-auto md:max-w-[1120px] md:px-8 md:pt-3 lg:px-10">
        <div aria-label="Filter recipes" className="flex gap-1 overflow-x-auto pb-0.5 md:gap-2">
          {recipeFilters.map((recipeFilter) => (
            <button
              key={recipeFilter}
              type="button"
              aria-pressed={filter === recipeFilter}
              onClick={() => setFilter(recipeFilter)}
              className={`min-w-[78px] flex-1 whitespace-nowrap rounded-full border px-3 py-1 text-[10px] leading-[14px] shadow-[0_1px_3px_rgba(54,36,36,0.06)] md:flex-none md:px-4 md:py-1.5 md:text-xs ${
                filter === recipeFilter
                  ? 'border-[#cf454b] bg-[#cf454b] font-medium text-white'
                  : 'border-[#e5e0e0] bg-white text-[#667085]'
              }`}
            >
              {recipeFilter}
            </button>
          ))}
        </div>

        <div className="mb-2 mt-3 flex items-center justify-between gap-2 md:mb-3 md:mt-5">
          <h2 className="text-[14px] font-semibold text-[#17252f] md:text-base">
            Active Recipes
            <span className="ml-1 font-medium text-[#8b7b79]">({visibleRecipes.length})</span>
          </h2>
          <span className="text-[10px] text-[#667085] md:text-xs">Bouquets &amp; wraps</span>
        </div>

        {error && (
          <div role="alert" className="mt-3 rounded-xl border border-[#fecaca] bg-white px-3 py-2 text-xs text-[#b42318]">
            <p>{error}</p>
            <button
              type="button"
              onClick={() => {
                setIsLoading(true)
                setReloadKey((current) => current + 1)
              }}
              className="mt-1 underline"
            >
              Retry
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="mt-3 rounded-xl border border-[#d4ebdc] bg-[#f2fbf5] px-3 py-2 text-xs text-[#16803c]">
            {notice}
          </p>
        )}

        {isLoading ? (
          <p className="py-8 text-center text-xs text-[#667085]">Loading recipes…</p>
        ) : visibleRecipes.length === 0 ? (
          <div className="mt-3 rounded-xl border border-[#e6e9e8] bg-white p-5 text-center text-xs text-[#667085]">
            No recipes match this view.
          </div>
        ) : (
          <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
            {visibleRecipes.map((recipe) => (
              <article
                key={recipe.product.product_id}
                className="flex flex-col rounded-[14px] border border-[#e5e2e2] bg-white px-4 py-3 shadow-[0_2px_6px_rgba(0,0,0,0.06)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <RecipeThumbnail imageUrl={recipe.product.image_url} name={recipe.product.product_name} />
                    <h2 className="text-[14px] font-bold leading-5 text-[#172b26]">
                      {recipe.product.product_name}
                    </h2>
                  </div>
                  <span className="shrink-0 text-[14px] font-bold text-[#172b26]">
                    ₱{recipe.product.selling_price.toLocaleString('en-PH')}
                  </span>
                </div>
                <p className="mt-1 text-[11.5px] leading-[1.4] text-[#667085]">
                  {recipe.materials.map((material) => (
                    `${formatRecipeQuantity(material.quantity_required)}x ${material.item_name}`
                  )).join(', ')}
                </p>
                <div className="mt-auto flex items-center pt-2">
                  <span
                    className={`rounded-full px-2 py-1 text-[8px] font-medium leading-[10px] md:text-[10px] ${
                      recipe.can_make > 0
                        ? 'bg-[#dcfce7] text-[#16803c]'
                        : 'bg-[#fee2e2] text-[#b42318]'
                    }`}
                  >
                    Can Make: {recipe.can_make}x
                  </span>
                  <div className="ml-auto flex items-center gap-3">
                    <button
                      type="button"
                      aria-label={`Delete ${recipe.product.product_name}`}
                      title="Remove recipe from active recipes"
                      disabled={isSaving}
                      onClick={() => {
                        setRecipeDeleteError('')
                        setNotice('')
                        setRecipeToDelete(recipe)
                      }}
                      className="grid size-7 place-items-center rounded-full text-[#98a2b3] transition-colors hover:text-[#cf454b] focus-visible:outline-2 focus-visible:outline-[#cf454b] disabled:opacity-50"
                    >
                      <Trash2 size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setDialogError('')
                        setNotice('')
                        setEditingRecipe(recipe)
                      }}
                      className="text-[9px] text-[#98a2b3] hover:text-[#bd3f45]"
                    >
                      Edit Recipe
                    </button>
                    {recipe.can_make === 0 && (
                      <Link
                        to="/stocks"
                        className="text-[9px] text-[#98a2b3] hover:text-[#bd3f45]"
                      >
                        Check Stock
                      </Link>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {(isAddingRecipe || editingRecipe) && (
        <RecipeFormDialog
          key={editingRecipe?.product.product_id ?? 'new'}
          recipe={editingRecipe}
          inventory={inventory}
          error={dialogError}
          isSaving={isSaving}
          onClose={closeDialog}
          onSave={(input, photo) => void handleSaveRecipe(input, photo)}
          onDelete={() => void handleDeleteRecipe()}
        />
      )}
      {recipeToDelete && (
        <div
          className="fixed inset-0 z-30 flex items-center justify-center bg-[#371e20]/35 px-4 py-6"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSaving) {
              setRecipeToDelete(null)
              setRecipeDeleteError('')
            }
          }}
        >
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="archive-recipe-title"
            className="w-full max-w-sm rounded-[22px] border border-[#eee8e8] bg-white p-5 text-[#17392d] shadow-[0_20px_60px_rgba(54,36,36,0.2)]"
          >
            <h2 id="archive-recipe-title" className="text-sm font-bold">
              Remove recipe?
            </h2>
            <p className="mt-2 text-xs leading-5 text-[#667085]">
              {`Remove "${recipeToDelete.product.product_name}" from active recipes? Past orders using this bouquet will stay intact.`}
            </p>
            {recipeDeleteError && (
              <p role="alert" className="mt-3 text-xs leading-5 text-[#b42318]">
                {recipeDeleteError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setRecipeToDelete(null)
                  setRecipeDeleteError('')
                }}
                className="rounded-full border border-[#e5e0e0] px-4 py-2 text-xs font-medium text-[#667085] hover:bg-[#fbf7f7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleArchiveRecipeFromCard()}
                className="rounded-full bg-[#cf454b] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Removing…' : 'Remove'}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

function formatRecipeQuantity(quantity: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(quantity)
}

export default RecipesPage