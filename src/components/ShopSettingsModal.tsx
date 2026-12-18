import { useEffect, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Settings, X } from 'lucide-react'
import { SHOP_CONFIG } from '../config/shopConfig'
import { getShopSettings, updateShopSettings } from '../services/flowerShopService'

interface ShopSettingsModalProps {
  onClose: () => void
}

const inputClassName =
  'w-full rounded-xl border border-[#F2D2D5] bg-white px-3.5 py-2.5 text-sm text-[#29242a] outline-none placeholder:text-[#a6979a] focus:border-[#D35B61] focus:ring-2 focus:ring-[#D35B61]/25'

function formatPeso(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`
}

function ShopSettingsModal({ onClose }: ShopSettingsModalProps) {
  const [shopName, setShopName] = useState(SHOP_CONFIG.shopName)
  const [shopLocation, setShopLocation] = useState(SHOP_CONFIG.shopLocation)
  const [gcashNumber, setGcashNumber] = useState(SHOP_CONFIG.gcashNumber)
  const [gcashAccountName, setGcashAccountName] = useState(SHOP_CONFIG.gcashAccountName)
  const [deliveryFee, setDeliveryFee] = useState(String(SHOP_CONFIG.deliveryFee))
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [successMessage, setSuccessMessage] = useState('')

  useEffect(() => {
    let active = true
    void getShopSettings()
      .then((settings) => {
        if (!active) return
        setShopName(settings.shopName)
        setShopLocation(settings.shopLocation)
        setGcashNumber(settings.gcashNumber)
        setGcashAccountName(settings.gcashAccountName)
        setDeliveryFee(String(settings.deliveryFee))
      })
      .catch((error: unknown) => {
        if (!active) return
        setErrorMessage(
          error instanceof Error ? error.message : 'Unable to load current shop settings.',
        )
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && !isSaving) {
        onClose()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isSaving, onClose])

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    setErrorMessage('')
    setSuccessMessage('')

    const parsedFee = Number(deliveryFee)
    if (!Number.isFinite(parsedFee) || parsedFee < 0) {
      setErrorMessage('Enter a valid non-negative delivery fee.')
      return
    }

    setIsSaving(true)
    try {
      const updated = await updateShopSettings({
        shopName,
        shopLocation,
        gcashNumber,
        gcashAccountName,
        deliveryFee: parsedFee,
      })
      setShopName(updated.shopName)
      setShopLocation(updated.shopLocation)
      setGcashNumber(updated.gcashNumber)
      setGcashAccountName(updated.gcashAccountName)
      setDeliveryFee(String(updated.deliveryFee))
      setSuccessMessage('Shop settings saved! The customer order form now uses these details.')
    } catch (error: unknown) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Could not save shop settings.',
      )
    } finally {
      setIsSaving(false)
    }
  }

  const parsedPreviewFee = Number(deliveryFee)
  const previewFeeLabel = Number.isFinite(parsedPreviewFee) && parsedPreviewFee >= 0
    ? formatPeso(Math.round(parsedPreviewFee * 100) / 100)
    : '₱0'

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#32191d]/45 backdrop-blur-xs sm:items-center sm:px-5 sm:py-6"
      onMouseDown={(event) => {
        if (!isSaving && event.target === event.currentTarget) {
          onClose()
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="shop-settings-title"
        className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-[24px] border border-[#F2D2D5] bg-white p-5 text-[#29242a] shadow-[0_24px_70px_rgba(74,21,32,0.22)] sm:rounded-[24px] sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#FDF4F5] text-[#A92F35]">
              <Settings size={19} aria-hidden="true" />
            </span>
            <div>
              <h2
                id="shop-settings-title"
                className="font-serif text-lg font-semibold text-[#33262a]"
              >
                Shop &amp; GCash Settings
              </h2>
              <p className="text-xs text-[#6f6468]">
                Changes apply directly to the public customer order form.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            aria-label="Close shop settings"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#FDF4F5] text-[#6f6468] transition-colors hover:bg-[#F2D2D5] hover:text-[#A92F35] disabled:opacity-50"
          >
            <X size={17} />
          </button>
        </div>

        {isLoading ? (
          <div className="py-10 text-center text-sm text-[#6f6468]">Loading shop settings…</div>
        ) : (
          <form onSubmit={(event) => void handleSubmit(event)} className="mt-5 space-y-3.5">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="settings-gcash-number" className="mb-1.5 block text-xs font-semibold text-[#49363a]">
                  GCash Number
                </label>
                <input
                  id="settings-gcash-number"
                  type="tel"
                  required
                  value={gcashNumber}
                  onChange={(event) => {
                    setGcashNumber(event.target.value)
                    setSuccessMessage('')
                  }}
                  placeholder="0917 555 0143"
                  className={inputClassName}
                />
              </div>
              <div>
                <label htmlFor="settings-gcash-name" className="mb-1.5 block text-xs font-semibold text-[#49363a]">
                  GCash Account Name
                </label>
                <input
                  id="settings-gcash-name"
                  type="text"
                  required
                  value={gcashAccountName}
                  onChange={(event) => {
                    setGcashAccountName(event.target.value)
                    setSuccessMessage('')
                  }}
                  placeholder="Bloomed Florals"
                  className={inputClassName}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="settings-shop-name" className="mb-1.5 block text-xs font-semibold text-[#49363a]">
                  Shop Name
                </label>
                <input
                  id="settings-shop-name"
                  type="text"
                  required
                  value={shopName}
                  onChange={(event) => {
                    setShopName(event.target.value)
                    setSuccessMessage('')
                  }}
                  placeholder="Bloomed"
                  className={inputClassName}
                />
              </div>
              <div>
                <label htmlFor="settings-shop-location" className="mb-1.5 block text-xs font-semibold text-[#49363a]">
                  Shop Location
                </label>
                <input
                  id="settings-shop-location"
                  type="text"
                  required
                  value={shopLocation}
                  onChange={(event) => {
                    setShopLocation(event.target.value)
                    setSuccessMessage('')
                  }}
                  placeholder="Iligan City"
                  className={inputClassName}
                />
              </div>
            </div>

            <div>
              <label htmlFor="settings-delivery-fee" className="mb-1.5 block text-xs font-semibold text-[#49363a]">
                Standard Delivery Fee (₱)
              </label>
              <input
                id="settings-delivery-fee"
                type="number"
                min={0}
                max={99999}
                step="0.01"
                required
                value={deliveryFee}
                onChange={(event) => {
                  setDeliveryFee(event.target.value)
                  setSuccessMessage('')
                }}
                className={inputClassName}
              />
            </div>

            <div className="rounded-xl border border-[#F2D2D5] bg-[#FDF4F5] p-3.5 text-xs">
              <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[#9b4350]">
                Live Order Form Preview
              </p>
              <p className="mt-1.5 font-semibold text-[#33262a]">
                GCash: {gcashNumber.trim() || '—'} · {gcashAccountName.trim() || '—'}
              </p>
              <p className="mt-0.5 text-[#6f6468]">
                {shopName.trim() || 'Bloomed'} · {shopLocation.trim() || 'Iligan City'} · Delivery Fee:{' '}
                {previewFeeLabel}
              </p>
            </div>

            {errorMessage && (
              <p role="alert" className="rounded-xl border border-[#fecaca] bg-[#fff5f5] px-3 py-2 text-xs text-[#b42318]">
                {errorMessage}
              </p>
            )}

            {successMessage && (
              <p role="status" className="flex items-center gap-2 rounded-xl border border-[#ccebd7] bg-[#f4fbf6] px-3 py-2 text-xs font-medium text-[#166534]">
                <Check size={14} aria-hidden="true" className="shrink-0" />
                <span>{successMessage}</span>
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={onClose}
                className="h-10 rounded-full border border-[#e3dede] bg-white px-4 text-xs font-semibold text-[#6f6468] transition-colors hover:bg-[#FDF4F5] disabled:opacity-50"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="h-10 rounded-full bg-[#A92F35] px-5 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#8E2429] disabled:cursor-wait disabled:opacity-60"
              >
                {isSaving ? 'Saving…' : 'Save Settings'}
              </button>
            </div>
          </form>
        )}
      </section>
    </div>,
    document.body,
  )
}

export default ShopSettingsModal
