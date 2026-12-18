export const DEFAULT_OPEN_HOUR = 8
export const DEFAULT_CLOSE_HOUR = 20
export const DEFAULT_MIN_LEAD_MINUTES = 120

export interface ShopScheduleRules {
  openHour?: number
  closeHour?: number
  minLeadMinutes?: number
  nowMs?: number
}

const manilaTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Manila',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

export function getManilaTimeParts(date: Date): { hour: number; minute: number } {
  const parts = manilaTimeFormatter.formatToParts(date)
  const hourPart = parts.find((part) => part.type === 'hour')?.value ?? '0'
  const minutePart = parts.find((part) => part.type === 'minute')?.value ?? '0'
  return {
    hour: Number(hourPart),
    minute: Number(minutePart),
  }
}

function formatHourLabel(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24
  const period = normalized >= 12 ? 'PM' : 'AM'
  const hour12 = normalized % 12 === 0 ? 12 : normalized % 12
  return `${hour12}:00 ${period}`
}

export function validateFulfillmentSchedule(
  date: Date,
  rules: ShopScheduleRules = {},
): { ok: true } | { ok: false; error: string } {
  if (!Number.isFinite(date.getTime())) {
    return {
      ok: false,
      error: 'Choose a valid delivery or pickup date and time.',
    }
  }

  const openHour = rules.openHour ?? DEFAULT_OPEN_HOUR
  const closeHour = rules.closeHour ?? DEFAULT_CLOSE_HOUR
  const minLeadMinutes = rules.minLeadMinutes ?? DEFAULT_MIN_LEAD_MINUTES
  const nowMs = rules.nowMs ?? Date.now()

  if (date.getTime() < nowMs + minLeadMinutes * 60_000) {
    const leadLabel =
      minLeadMinutes >= 60 && minLeadMinutes % 60 === 0
        ? `${minLeadMinutes / 60} ${minLeadMinutes === 60 ? 'hour' : 'hours'}`
        : `${minLeadMinutes} minutes`
    return {
      ok: false,
      error: `Choose a delivery or pickup time at least ${leadLabel} from now.`,
    }
  }

  const { hour, minute } = getManilaTimeParts(date)
  if (hour < openHour || hour > closeHour || (hour === closeHour && minute > 0)) {
    return {
      ok: false,
      error: `Delivery and pickup hours are ${formatHourLabel(openHour)} to ${formatHourLabel(closeHour)} (PHT).`,
    }
  }

  return { ok: true }
}

export function buildRejectionNotificationMessage(input: {
  customerName: string
  orderRef: string
  reason: string
  shopName: string
}): string {
  const firstName = input.customerName.trim().split(/\s+/)[0] || 'there'
  const cleanReason = input.reason.trim()
  const shop = input.shopName.trim() || 'Bloomed'
  return `Hi ${firstName}, we are sorry we could not proceed with your ${shop} order ${input.orderRef}. Reason: ${cleanReason}. Please reply if you would like to choose an alternative bouquet or reschedule. Thank you!`
}

export function buildSmsHref(phone: string, message: string): string {
  const cleanPhone = phone.replace(/[^\d+]/g, '')
  return `sms:${cleanPhone}?body=${encodeURIComponent(message)}`
}
