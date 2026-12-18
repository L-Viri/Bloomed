import { Copy, Expand, ExternalLink, Image as ImageIcon, MessageCircle, Receipt, Send, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate, useParams } from 'react-router-dom'
import { SHOP_CONFIG } from '../config/shopConfig'
import {
  getOrderDetails,
  getPaymentReceiptUrl,
  transitionOrderStatus,
  verifyPaymentAndConfirmOrder,
  type OrderRecord,
  type OrderWorkflowStatus,
} from '../services/flowerShopService'
import {
  getReadableItemDetails,
  parseOrderNotes,
} from '../utils/orderPresentation'
import { parseAddOnCharge } from '../utils/orderPricing'
import {
  buildRejectionNotificationMessage,
  buildSmsHref,
} from '../utils/scheduleValidation'

const REJECTION_REASON_PRESETS = [
  'Unavailable / insufficient flower stock',
  'Payment not received / window expired',
  'Delivery area or schedule unavailable',
  'Other',
] as const

interface PaymentWindowState {
  label: string
  tone: 'neutral' | 'warning' | 'expired'
  deadlineLabel: string
  isExpired: boolean
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

function formatCurrency(amount: number): string {
  return `₱${amount.toLocaleString('en-PH', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`
}

function parseDateValue(value: string): Date {
  const cleaned = value.replace(/\s*\(?PHT\)?\s*$/i, '').trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
    return new Date(`${cleaned}T00:00:00+08:00`)
  }
  const normalized = cleaned.replace(/^(\d{4}-\d{2}-\d{2})\s+/, '$1T')
  const hasTimezone = /(?:z|[+-]\d{2}(?::?\d{2})?)$/i.test(normalized)
  return new Date(hasTimezone ? normalized : `${normalized}+08:00`)
}

function formatDateTime(value: string): string {
  const parsed = parseDateValue(value)
  if (!Number.isFinite(parsed.getTime())) return value
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Asia/Manila',
  }).format(parsed)
}

function getPaymentWindow(
  deadlineValue: string | null | undefined,
  orderDate: string,
  nowMs: number,
): PaymentWindowState | null {
  const deadlineDate = deadlineValue
    ? parseDateValue(deadlineValue)
    : new Date(parseDateValue(orderDate).getTime() + 24 * 60 * 60 * 1000)

  if (!Number.isFinite(deadlineDate.getTime())) return null

  const remainingMs = deadlineDate.getTime() - nowMs
  const deadlineLabel = formatDateTime(deadlineDate.toISOString())

  if (remainingMs <= 0) {
    return {
      label: 'Window Expired',
      tone: 'expired',
      deadlineLabel,
      isExpired: true,
    }
  }

  const totalMinutes = Math.ceil(remainingMs / 60_000)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  const label = hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`

  return {
    label,
    tone: hours < 3 ? 'warning' : 'neutral',
    deadlineLabel,
    isExpired: false,
  }
}

function OrderDetailsPage() {
  const { orderId } = useParams()
  const navigate = useNavigate()
  const numericOrderId = Number(orderId)
  const [record, setRecord] = useState<OrderRecord | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [error, setError] = useState('')
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [isConfirmDeliverOpen, setIsConfirmDeliverOpen] = useState(false)
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false)
  const [selectedRejectionPreset, setSelectedRejectionPreset] = useState<string>(
    REJECTION_REASON_PRESETS[0],
  )
  const [rejectionReasonInput, setRejectionReasonInput] = useState('')
  const [rejectModalError, setRejectModalError] = useState('')
  const [copiedNotification, setCopiedNotification] = useState(false)
  const [loadedReceipt, setLoadedReceipt] = useState<{
    path: string
    url: string | null
    error: string
  } | null>(null)
  const [isReceiptLightboxOpen, setIsReceiptLightboxOpen] = useState(false)

  useEffect(() => {
    const intervalId = window.setInterval(() => setNowMs(Date.now()), 60_000)
    return () => window.clearInterval(intervalId)
  }, [])

  useEffect(() => {
    if (!copiedNotification) return
    const timer = window.setTimeout(() => setCopiedNotification(false), 2000)
    return () => window.clearTimeout(timer)
  }, [copiedNotification])

  useEffect(() => {
    if (!isConfirmDeliverOpen && !isRejectModalOpen && !isReceiptLightboxOpen) return
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        setIsReceiptLightboxOpen(false)
        if (!isSaving) {
          setIsConfirmDeliverOpen(false)
          setIsRejectModalOpen(false)
        }
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isConfirmDeliverOpen, isReceiptLightboxOpen, isRejectModalOpen, isSaving])

  const receiptPath = record?.payment?.receipt_image_path?.trim() ?? ''

  useEffect(() => {
    if (!receiptPath) return
    let active = true
    void getPaymentReceiptUrl(receiptPath)
      .then((url) => {
        if (!active) return
        setLoadedReceipt({ path: receiptPath, url, error: '' })
      })
      .catch((receiptError: unknown) => {
        if (!active) return
        setLoadedReceipt({
          path: receiptPath,
          url: null,
          error: getErrorMessage(receiptError, 'Could not load payment receipt.'),
        })
      })

    return () => {
      active = false
    }
  }, [receiptPath])

  useEffect(() => {
    let active = true
    void getOrderDetails(numericOrderId)
      .then((order) => {
        if (!active) return
        if (!order) {
          setError('This order could not be found.')
        } else {
          setRecord(order)
          setError('')
        }
      })
      .catch((loadError: unknown) => {
        if (active) {
          setError(getErrorMessage(loadError, 'Could not load this order.'))
        }
      })
      .finally(() => {
        if (active) {
          setIsLoading(false)
        }
      })

    return () => {
      active = false
    }
  }, [numericOrderId])

  async function handleVerifyPayment(): Promise<void> {
    if (!record?.payment) {
      setError('No submitted payment is available to verify.')
      return
    }

    setIsSaving(true)
    setError('')
    try {
      await verifyPaymentAndConfirmOrder(
        record.order.order_id,
        record.payment.payment_id,
      )
      navigate('/orders', {
        state: { notice: `Order ${record.order_number} payment verified.` },
      })
    } catch (actionError) {
      setError(getErrorMessage(actionError, 'Could not verify payment.'))
    } finally {
      setIsSaving(false)
    }
  }

  function openRejectModal(): void {
    if (!record) return
    setRejectModalError('')
    const orderExpired = record.order.order_status.trim().toLowerCase() === 'expired'
    if (orderExpired || paymentWindow?.isExpired) {
      setSelectedRejectionPreset('Payment not received / window expired')
      setRejectionReasonInput('Payment not received within the 24-hour verification window')
    } else if (!record.stock.available) {
      const missingItems = record.stock.shortages.map((s) => s.item_name).join(', ')
      setSelectedRejectionPreset('Unavailable / insufficient flower stock')
      setRejectionReasonInput(
        missingItems
          ? `Unavailable stock for: ${missingItems}`
          : 'Unavailable / insufficient flower stock',
      )
    } else {
      setSelectedRejectionPreset(REJECTION_REASON_PRESETS[0])
      setRejectionReasonInput(REJECTION_REASON_PRESETS[0])
    }
    setIsRejectModalOpen(true)
  }

  async function handleStatusTransition(
    status: OrderWorkflowStatus,
    options: { rejectionReason?: string } = {},
  ): Promise<void> {
    if (!record) return

    setIsSaving(true)
    setError('')
    try {
      await transitionOrderStatus(record.order.order_id, status, options)
      if (status === 'Rejected') {
        const refreshed = await getOrderDetails(record.order.order_id)
        setRecord(
          refreshed ?? {
            ...record,
            order: {
              ...record.order,
              order_status: 'Rejected',
              rejection_reason: options.rejectionReason ?? null,
            },
          },
        )
        setIsRejectModalOpen(false)
        return
      }
      navigate('/orders', {
        state: status === 'Delivered'
          ? { notice: `Order ${record.order_number} marked as delivered.` }
          : undefined,
      })
    } catch (actionError) {
      setError(getErrorMessage(actionError, 'Could not update order.'))
    } finally {
      setIsSaving(false)
    }
  }

  if (isLoading) {
    return <p className="px-4 py-8 text-center text-sm text-[#52625d] md:py-12">Loading order…</p>
  }

  if (!record) {
    return (
      <div className="px-4 py-8 text-center md:py-12">
        <p role="alert" className="text-sm text-[#b42318]">{error}</p>
        <button
          type="button"
          onClick={() => navigate('/orders')}
          className="mt-3 text-sm font-medium text-[#bd3f45] underline"
        >
          Back to orders
        </button>
      </div>
    )
  }

  const parsedNotes = parseOrderNotes(record)
  const fulfillmentType = record.fulfillment?.fulfillment_type
    ?? parsedNotes.fulfillmentType
    ?? 'Delivery'
  const scheduledAtLabel = record.fulfillment?.fulfillment_date
    ? formatDateTime(record.fulfillment.fulfillment_date)
    : parsedNotes.scheduledAt
      ? formatDateTime(parsedNotes.scheduledAt)
      : formatDateTime(record.order.order_date)
  const recipientName = parsedNotes.recipientName ?? record.customer_name
  const recipientPhone = parsedNotes.recipientContactNumber ?? record.customer_phone
  const deliveryAddress = record.fulfillment?.delivery_address ?? parsedNotes.deliveryAddress
  const displayCharges = record.charges.length
    ? record.charges
    : [
        ...parsedNotes.addOns.map((label) => parseAddOnCharge(label)),
        ...(fulfillmentType.toLowerCase() === 'delivery'
          ? [{ label: 'Delivery Fee', amount: 75 }]
          : []),
      ]
  const normalizedOrderStatus = record.order.order_status.trim().toLowerCase()
  const isPendingPayment = normalizedOrderStatus === 'pending payment'
  const isExpiredOrder = normalizedOrderStatus === 'expired'
  const isRejectedOrder = normalizedOrderStatus === 'rejected'
  const isDeliveredOrder = normalizedOrderStatus === 'delivered'
  const isSingleButtonStatus = record.order.order_status === 'Confirmed'
    || record.order.order_status === 'Ready'
  const deliveredAt = record.order.delivered_at
  const savedRejectionReason = record.order.rejection_reason?.trim() || ''
  const rejectionNotificationText = buildRejectionNotificationMessage({
    customerName: record.customer_name,
    orderRef: record.order_number,
    reason: savedRejectionReason || 'Requested items are currently unavailable',
    shopName: SHOP_CONFIG.shopName,
  })
  const messengerHref = parsedNotes.messengerAccount && /^https?:\/\//i.test(parsedNotes.messengerAccount)
    ? parsedNotes.messengerAccount
    : null
  const previewNotificationText = buildRejectionNotificationMessage({
    customerName: record.customer_name,
    orderRef: record.order_number,
    reason: rejectionReasonInput.trim() || 'Reason required above',
    shopName: SHOP_CONFIG.shopName,
  })
  const mobileBottomPadding = isPendingPayment || isSingleButtonStatus
    ? 'pb-[175px]'
    : isExpiredOrder
      ? 'pb-[130px]'
      : 'pb-6'
  const paymentDeadline = (record.order as { payment_deadline?: string | null }).payment_deadline
  const paymentWindow = isPendingPayment
    ? getPaymentWindow(paymentDeadline, record.order.order_date, nowMs)
    : null
  const canVerifyPayment = isPendingPayment
    && !paymentWindow?.isExpired
    && record.payment?.payment_status.trim().toLowerCase() === 'pending verification'
    && record.stock.available
  const isLoadingReceipt = Boolean(receiptPath) && loadedReceipt?.path !== receiptPath
  const receiptUrl = loadedReceipt?.path === receiptPath ? loadedReceipt.url : null
  const receiptLoadError = loadedReceipt?.path === receiptPath ? loadedReceipt.error : ''
  const receiptUploadedAt = record.payment?.receipt_uploaded_at?.trim() ?? ''

  return (
    <div className={`mx-auto grid w-full max-w-[680px] grid-cols-1 items-start gap-4 px-4 ${mobileBottomPadding} pt-4 md:max-w-[1120px] md:grid-cols-[minmax(0,1fr)_minmax(0,1.08fr)] md:gap-6 md:px-8 md:pb-10 md:pt-8 lg:px-10`}>
      <section className="min-w-0 rounded-[17px] border border-[#e6e1e1] bg-white px-4 py-4 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:px-5 md:py-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-[14px] font-semibold md:text-base">
            {record.order_number}
          </h2>
          <span className="text-[10px] text-[#667085] md:text-xs">
            Placed {formatDateTime(record.order.order_date)}
          </span>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2">
          <div className="min-w-0 rounded-xl bg-[#fbf8f8] p-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-wide text-[#667085] md:text-[11px]">
              Buyer Details
            </h3>
            <p className="mt-1.5 break-words text-xs font-semibold text-[#202b3c] md:text-sm">
              {record.customer_name}
            </p>
            <p className="mt-1 break-words text-[11px] text-[#667085] md:text-xs">
              {record.customer_phone ?? 'No phone number'}
            </p>
            {parsedNotes.messengerAccount && (
              <p className="mt-1 break-all text-[10px] text-[#667085] md:text-[11px]">
                Messenger: {parsedNotes.messengerAccount}
              </p>
            )}
          </div>
          <div className="min-w-0 rounded-xl bg-[#fff8f8] p-3">
            <h3 className="text-[10px] font-semibold uppercase tracking-wide text-[#9a4952] md:text-[11px]">
              Recipient Details
            </h3>
            <p className="mt-1.5 break-words text-xs font-semibold text-[#202b3c] md:text-sm">
              {recipientName}
            </p>
            <p className="mt-1 break-words text-[11px] text-[#667085] md:text-xs">
              {recipientPhone ?? 'No contact number'}
            </p>
            <p className="mt-1 text-[10px] text-[#667085] md:text-[11px]">
              {fulfillmentType} · {scheduledAtLabel}
            </p>
            {deliveryAddress && (
              <p className="mt-1 break-words text-[10px] leading-4 text-[#667085] md:text-[11px]">
                Address: {deliveryAddress}
              </p>
            )}
            {parsedNotes.giftMessage && (
              <p className="mt-1 whitespace-pre-line break-words text-[10px] leading-4 text-[#667085] md:text-[11px]">
                Note: {parsedNotes.giftMessage}
              </p>
            )}
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          {isPendingPayment && (
            <span
              className={`rounded-full px-2.5 py-1 text-[9px] font-medium md:text-[10px] ${
                record.stock.available
                  ? 'bg-[#dcfce7] text-[#16803c]'
                  : 'bg-[#fee2e2] text-[#b42318]'
              }`}
            >
              {record.stock.available ? 'Stock Available' : 'Stock Unavailable'}
            </span>
          )}
          <span
            className={`rounded-full px-2.5 py-1 text-[9px] font-medium md:text-[10px] ${
              isPendingPayment
                ? 'bg-[#fff1c2] text-[#b45309]'
                : isRejectedOrder || isExpiredOrder
                  ? 'bg-[#fee2e2] text-[#b42318]'
                  : 'bg-[#dcfce7] text-[#16803c]'
            }`}
          >
            {record.order.order_status}
          </span>
          {isDeliveredOrder && deliveredAt && (
            <span className="ml-auto text-[10px] text-[#667085] md:text-xs">
              Delivered {formatDateTime(deliveredAt)}
            </span>
          )}
          {paymentWindow && (
            <span
              title={`Payment due ${paymentWindow.deadlineLabel} (PHT)`}
              className={`ml-auto rounded-full px-2 py-0.5 text-[10px] font-medium md:text-xs ${
                paymentWindow.tone === 'expired'
                  ? 'bg-[#fee2e2] text-[#b42318]'
                  : paymentWindow.tone === 'warning'
                    ? 'bg-[#fff1c2] text-[#b45309]'
                    : 'text-[#667085]'
              }`}
            >
              {paymentWindow.label}
            </span>
          )}
        </div>
      </section>

      <section className="min-w-0 rounded-[17px] border border-[#e6e1e1] bg-white px-4 py-4 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:col-start-2 md:row-start-1 md:row-span-3 md:px-5 md:py-5">
        <div className="flex items-baseline justify-between gap-3 border-b border-[#e6e1e1] pb-2.5">
          <h2 className="text-[14px] font-semibold md:text-base">Order Items</h2>
          <span className="shrink-0 text-[14px] font-bold md:text-base">{formatCurrency(record.order.total_amount)}</span>
        </div>

        <div className="divide-y divide-[#ece8e8]">
          {record.items.map((item) => (
            <div key={item.order_item_id} className="py-3">
              <div className="flex justify-between gap-3 text-[12px] font-semibold md:text-sm">
                <span className="min-w-0">{item.quantity}x {item.product_name}</span>
                <span className="shrink-0">{formatCurrency(item.sub_total)}</span>
              </div>
              {getReadableItemDetails(item.details) && (
                <p className="mt-1 text-[10px] leading-4 text-[#667085] md:text-xs">
                  {getReadableItemDetails(item.details)}
                </p>
              )}
            </div>
          ))}
        </div>

        {displayCharges.length > 0 && (
          <div className="border-t border-[#e6e1e1] pt-2.5">
            <h3 className="mb-1.5 text-[10px] text-[#667085] md:text-xs">Add-Ons &amp; Fees</h3>
            <div className="space-y-1.5">
              {displayCharges.map((charge) => (
                <div key={charge.label} className="flex justify-between gap-3 text-[11px] md:text-xs">
                  <span className="min-w-0">{charge.label}</span>
                  {charge.amount > 0 && <span className="shrink-0">+{formatCurrency(charge.amount)}</span>}
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-2.5 flex justify-between gap-3 border-t border-[#e6e1e1] pt-3 text-[14px] font-bold md:text-base">
          <span>Total Amount</span>
          <span className="shrink-0">{formatCurrency(record.order.total_amount)}</span>
        </div>
      </section>

      <section className="min-w-0 rounded-[17px] border border-[#e6e1e1] bg-white px-4 py-4 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:col-start-1 md:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Receipt size={16} className="text-[#a92f35]" aria-hidden="true" />
            <h2 className="text-[14px] font-semibold md:text-base">Payment Proof &amp; Receipt</h2>
          </div>
          {record.payment ? (
            <span
              className={`rounded-full px-2.5 py-1 text-[10px] font-semibold ${
                receiptPath
                  ? 'bg-[#e0f2fe] text-[#0369a1]'
                  : 'bg-[#f2f4f7] text-[#667085]'
              }`}
            >
              {receiptPath ? 'Receipt Attached' : 'No Receipt Attached'}
            </span>
          ) : (
            <span className="rounded-full bg-[#f2f4f7] px-2.5 py-1 text-[10px] font-semibold text-[#667085]">
              Unpaid
            </span>
          )}
        </div>

        {record.payment ? (
          <div className="mt-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#fbf8f8] px-3 py-2 text-xs text-[#52625d]">
              <span>
                Method: <strong className="text-[#172b26]">{record.payment.payment_method}</strong>
              </span>
              <span>
                Status: <strong className="text-[#172b26]">{record.payment.payment_status}</strong>
              </span>
            </div>

            {receiptPath ? (
              isLoadingReceipt ? (
                <div className="flex h-32 items-center justify-center rounded-xl border border-[#ece8e8] bg-[#fbf8f8] text-xs text-[#667085]">
                  Loading receipt screenshot…
                </div>
              ) : receiptLoadError ? (
                <p role="alert" className="rounded-xl bg-[#fff5f5] px-3 py-2 text-xs text-[#b42318]">
                  {receiptLoadError}
                </p>
              ) : receiptUrl ? (
                <div className="space-y-2">
                  <div className="relative overflow-hidden rounded-xl border border-[#e6e1e1] bg-[#fbf8f8]">
                    <img
                      src={receiptUrl}
                      alt={`Payment receipt for ${record.order_number}`}
                      className="max-h-64 w-full object-contain"
                    />
                    <button
                      type="button"
                      onClick={() => setIsReceiptLightboxOpen(true)}
                      className="absolute right-2.5 top-2.5 inline-flex items-center gap-1 rounded-full border border-[#e6e1e1] bg-white/95 px-2.5 py-1 text-[11px] font-semibold text-[#202b3c] shadow-sm transition-colors hover:bg-white"
                    >
                      <Expand size={12} aria-hidden="true" />
                      Inspect Full Receipt
                    </button>
                  </div>
                  {receiptUploadedAt && (
                    <p className="text-[11px] text-[#667085]">
                      Uploaded {formatDateTime(receiptUploadedAt)}
                    </p>
                  )}
                </div>
              ) : null
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#e3dede] bg-[#fbfafa] px-3 py-3 text-xs leading-5 text-[#667085]">
                <ImageIcon size={16} className="mt-0.5 shrink-0 text-[#98a2b3]" aria-hidden="true" />
                <span>
                  No receipt screenshot uploaded via the order form yet.
                  {isPendingPayment
                    ? ' You can still click Verify Payment & Confirm if the customer sent proof via Messenger or directly in GCash.'
                    : ''}
                </span>
              </div>
            )}
          </div>
        ) : (
          <p className="mt-2.5 text-xs text-[#667085]">
            No payment record submitted for this order yet.
          </p>
        )}
      </section>

      {isRejectedOrder && (
        <section className="rounded-[17px] border border-[#f2d5d5] bg-white px-4 py-4 shadow-[0_2px_8px_rgba(54,36,36,0.07)] md:col-span-2 md:px-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#b42318] md:text-base">
                Order Rejected
              </h2>
              <p className="mt-1 text-xs leading-5 text-[#344054]">
                {savedRejectionReason
                  ? `Reason: ${savedRejectionReason}`
                  : 'No rejection reason recorded.'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {record.customer_phone && (
                <a
                  href={buildSmsHref(record.customer_phone, rejectionNotificationText)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#cf454b] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#b9363e]"
                >
                  <Send size={13} aria-hidden="true" />
                  Notify via SMS
                </a>
              )}
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(rejectionNotificationText)
                  setCopiedNotification(true)
                }}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#e3dede] bg-white px-3.5 text-xs font-medium text-[#344054] transition-colors hover:bg-[#fbf7f7]"
              >
                <Copy size={13} aria-hidden="true" />
                {copiedNotification ? 'Message Copied!' : 'Copy Message'}
              </button>
              {messengerHref && (
                <a
                  href={messengerHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#d4e3fa] bg-[#f4f8ff] px-3.5 text-xs font-medium text-[#1849a9] transition-colors hover:bg-[#e6f0ff]"
                >
                  <MessageCircle size={13} aria-hidden="true" />
                  Open Messenger
                </a>
              )}
            </div>
          </div>
          <p className="mt-3 rounded-xl bg-[#fff8f8] px-3 py-2 text-[11px] leading-5 text-[#667085] md:text-xs">
            <span className="font-semibold text-[#344054]">Customer message: </span>
            {rejectionNotificationText}
          </p>
        </section>
      )}

      {(isPendingPayment || isExpiredOrder || isSingleButtonStatus || error) && (
        <div className="fixed inset-x-0 bottom-[calc(82px+env(safe-area-inset-bottom))] z-10 w-full space-y-2 border-t border-[#eee8e8] bg-white/95 px-4 pb-[max(22px,env(safe-area-inset-bottom))] pt-3 backdrop-blur-sm md:static md:inset-auto md:z-auto md:col-start-1 md:mt-0 md:border-0 md:bg-transparent md:p-0 md:backdrop-blur-none">
          <div className="mx-auto max-w-[680px] space-y-2 md:max-w-none">
            {error && (
              <p
                role="alert"
                className="rounded-xl border border-[#fecaca] bg-[#fff5f5] px-3 py-2 text-center text-xs text-[#b42318]"
              >
                {error}
              </p>
            )}

            {isPendingPayment ? (
              <>
                <button
                  type="button"
                  disabled={!canVerifyPayment || isSaving}
                  onClick={() => void handleVerifyPayment()}
                  className="h-[48px] w-full rounded-[16px] bg-[#cf454b] text-[12px] font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:cursor-not-allowed disabled:opacity-45 md:h-[52px] md:text-sm"
                >
                  {isSaving ? 'Processing…' : 'Verify Payment & Confirm'}
                </button>
                {!record.payment && (
                  <p className="text-center text-[10px] text-[#667085] md:text-xs">
                    Waiting for the customer to submit payment.
                  </p>
                )}
                {paymentWindow?.isExpired && (
                  <p className="text-center text-[10px] text-[#b42318] md:text-xs">
                    24-hour payment window expired ({paymentWindow.deadlineLabel}).
                  </p>
                )}
                {!record.stock.available && (
                  <p className="text-center text-[10px] text-[#b42318] md:text-xs">
                    Stock is unavailable. Reject this order or restock before confirming.
                  </p>
                )}
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={openRejectModal}
                  className="h-[48px] w-full rounded-[16px] border border-[#e3dede] bg-white text-[13px] font-medium text-[#667085] transition-colors hover:bg-[#fbf7f7] disabled:opacity-50 md:h-[52px] md:text-sm"
                >
                  Reject Order
                </button>
              </>
            ) : isExpiredOrder ? (
              <>
                <p className="text-center text-[10px] text-[#b42318] md:text-xs">
                  24-hour payment window expired. Reject this order to clear it from active queues and notify the customer.
                </p>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={openRejectModal}
                  className="h-[48px] w-full rounded-[16px] border border-[#f2d5d5] bg-[#fff5f5] text-[13px] font-semibold text-[#b42318] transition-colors hover:bg-[#fee2e2] disabled:opacity-50 md:h-[52px] md:text-sm"
                >
                  Reject Order
                </button>
              </>
            ) : record.order.order_status === 'Confirmed' ? (
              <>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => void handleStatusTransition('Ready')}
                  className="h-[48px] w-full rounded-[16px] bg-[#cf454b] text-[12px] font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50 md:h-[52px] md:text-sm"
                >
                  {isSaving ? 'Updating…' : 'Mark Order Ready'}
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={openRejectModal}
                  className="h-[44px] w-full rounded-[16px] border border-[#e3dede] bg-white text-[12px] font-medium text-[#667085] transition-colors hover:bg-[#fbf7f7] disabled:opacity-50 md:h-[48px] md:text-sm"
                >
                  Reject Order
                </button>
              </>
            ) : record.order.order_status === 'Ready' ? (
              <>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={() => setIsConfirmDeliverOpen(true)}
                  className="h-[48px] w-full rounded-[16px] bg-[#cf454b] text-[12px] font-semibold text-white transition-colors hover:bg-[#b9363e] disabled:opacity-50 md:h-[52px] md:text-sm"
                >
                  {isSaving ? 'Updating…' : 'Mark Order Delivered'}
                </button>
                <button
                  type="button"
                  disabled={isSaving}
                  onClick={openRejectModal}
                  className="h-[44px] w-full rounded-[16px] border border-[#e3dede] bg-white text-[12px] font-medium text-[#667085] transition-colors hover:bg-[#fbf7f7] disabled:opacity-50 md:h-[48px] md:text-sm"
                >
                  Reject Order
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}

      {isRejectModalOpen && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#10231c]/45 px-4"
          onMouseDown={(event) => {
            if (!isSaving && event.target === event.currentTarget) {
              setIsRejectModalOpen(false)
            }
          }}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-labelledby="reject-order-title"
            onSubmit={(event) => {
              event.preventDefault()
              const trimmed = rejectionReasonInput.trim()
              if (!trimmed) {
                setRejectModalError('Enter a reason for rejecting this order.')
                return
              }
              setRejectModalError('')
              void handleStatusTransition('Rejected', { rejectionReason: trimmed })
            }}
            className="w-full max-w-[440px] rounded-[24px] border border-white/70 bg-[#fbfdfc] p-5 text-[#17392d] shadow-[0_24px_70px_rgba(12,43,30,0.24)]"
          >
            <h3 id="reject-order-title" className="text-base font-semibold text-[#172b26]">
              Reject {record.order_number}?
            </h3>
            <p className="mt-1 text-xs leading-5 text-[#52625d]">
              Choose or enter a reason so you can notify {record.customer_name} immediately after rejecting.
            </p>
            {isSingleButtonStatus && (
              <p className="mt-2 rounded-xl border border-[#fde68a] bg-[#fffbeb] px-3 py-2 text-[11px] leading-4 text-[#92400e]">
                Stock was already deducted when this order was confirmed. Restock manually if materials were not used.
              </p>
            )}

            <div className="mt-3 flex flex-wrap gap-1.5">
              {REJECTION_REASON_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setSelectedRejectionPreset(preset)
                    setRejectModalError('')
                    if (preset === 'Unavailable / insufficient flower stock' && !record.stock.available) {
                      const missingItems = record.stock.shortages.map((s) => s.item_name).join(', ')
                      setRejectionReasonInput(
                        missingItems
                          ? `Unavailable stock for: ${missingItems}`
                          : preset,
                      )
                    } else if (preset === 'Other') {
                      setRejectionReasonInput('')
                    } else {
                      setRejectionReasonInput(preset)
                    }
                  }}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    selectedRejectionPreset === preset
                      ? 'border-[#cf454b] bg-[#fff1f1] text-[#b42318]'
                      : 'border-[#dce8e2] bg-white text-[#52625d] hover:bg-[#f5faf7]'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>

            <label className="mt-3 block text-xs font-semibold text-[#29483b]">
              Rejection Reason *
              <textarea
                rows={3}
                maxLength={1000}
                required
                value={rejectionReasonInput}
                onChange={(event) => {
                  setRejectionReasonInput(event.target.value)
                  if (rejectModalError) setRejectModalError('')
                }}
                placeholder="Explain why this order cannot be fulfilled..."
                className="mt-1.5 w-full resize-y rounded-[12px] border border-[#dce8e2] bg-white px-3 py-2 text-xs font-normal text-[#17392d] outline-none focus:border-[#cf454b] focus:ring-2 focus:ring-[#f7dadd]"
              />
            </label>

            <div className="mt-3 rounded-xl bg-[#fff8f8] p-3">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-[#9a4952]">
                Customer SMS / Message Preview
              </p>
              <p className="mt-1 text-[11px] leading-4 text-[#52625d]">
                {previewNotificationText}
              </p>
            </div>

            {rejectModalError && (
              <p role="alert" className="mt-2 text-xs text-[#b42318]">
                {rejectModalError}
              </p>
            )}

            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setIsRejectModalOpen(false)}
                className="h-10 rounded-[12px] border border-[#dce8e2] bg-white text-xs font-semibold text-[#52625d] hover:bg-[#f5faf7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="h-10 rounded-[12px] bg-[#cf454b] text-xs font-semibold text-white hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Rejecting…' : 'Confirm Rejection'}
              </button>
            </div>
          </form>
        </div>
      )}

      {isConfirmDeliverOpen && (
        <div
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#10231c]/45 px-4"
          onMouseDown={(event) => {
            if (!isSaving && event.target === event.currentTarget) {
              setIsConfirmDeliverOpen(false)
            }
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirm-deliver-title"
            className="w-full max-w-[360px] rounded-[24px] border border-white/70 bg-[#fbfdfc] p-5 text-[#17392d] shadow-[0_24px_70px_rgba(12,43,30,0.24)]"
          >
            <h3
              id="confirm-deliver-title"
              className="text-base font-semibold text-[#172b26]"
            >
              Mark {record.order_number} as delivered?
            </h3>
            <p className="mt-1.5 text-xs leading-5 text-[#52625d]">
              This completes the order for {record.customer_name} and moves it to Completed Orders.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setIsConfirmDeliverOpen(false)}
                className="h-10 rounded-[12px] border border-[#dce8e2] bg-white text-xs font-semibold text-[#52625d] hover:bg-[#f5faf7] disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => {
                  setIsConfirmDeliverOpen(false)
                  void handleStatusTransition('Delivered')
                }}
                className="h-10 rounded-[12px] bg-[#cf454b] text-xs font-semibold text-white hover:bg-[#b9363e] disabled:opacity-50"
              >
                {isSaving ? 'Updating…' : 'Confirm Delivery'}
              </button>
            </div>
          </div>
        </div>
      )}
      {isReceiptLightboxOpen && receiptUrl && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Payment receipt for ${record.order_number}`}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#231015]/80 p-4 backdrop-blur-xs"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsReceiptLightboxOpen(false)
            }
          }}
        >
          <div className="relative max-h-[90dvh] w-full max-w-2xl overflow-hidden rounded-2xl bg-white p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between gap-2 px-1">
              <p className="text-xs font-semibold text-[#19253a] md:text-sm">
                Payment Receipt · {record.order_number} ({formatCurrency(record.order.total_amount)})
              </p>
              <div className="flex items-center gap-1.5">
                {receiptUrl.startsWith('https://') && (
                  <a
                    href={receiptUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1 rounded-full border border-[#e6e1e1] px-2.5 text-xs font-medium text-[#344054] hover:bg-[#fbf8f8]"
                  >
                    <ExternalLink size={12} aria-hidden="true" />
                    Open
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setIsReceiptLightboxOpen(false)}
                  aria-label="Close receipt preview"
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-[#fff3f3] text-[#19253a] hover:bg-[#f7dadd]"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <img
              src={receiptUrl}
              alt={`Full payment receipt for ${record.order_number}`}
              className="max-h-[78dvh] w-full rounded-xl bg-[#fbf8f8] object-contain"
            />
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

export default OrderDetailsPage