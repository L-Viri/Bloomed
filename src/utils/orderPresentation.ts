import type { OrderRecord } from '../services/flowerShopService'

export interface ParsedOrderNotes {
  recipientName: string | null
  recipientContactNumber: string | null
  deliveryAddress: string | null
  fulfillmentType: string | null
  scheduledAt: string | null
  addOns: string[]
  giftMessage: string | null
  messengerAccount: string | null
  itemDescriptions: string[]
}

const STRUCTURED_NOTE_PREFIX =
  /^(Buyer:|Recipient:|Fulfillment:|Scheduled:|Delivery address:|Add-on:|Card message:|Messenger:)/i

export function getReadableItemDetails(details: string): string {
  const lines: string[] = []

  for (const rawLine of details.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    if (/^Card message:\s*/i.test(line)) {
      break
    }
    if (STRUCTURED_NOTE_PREFIX.test(line)) {
      continue
    }
    lines.push(line)
  }

  return lines.join(' · ')
}

export function parseOrderNotes(record: OrderRecord): ParsedOrderNotes {
  const parsed: ParsedOrderNotes = {
    recipientName: null,
    recipientContactNumber: null,
    deliveryAddress: null,
    fulfillmentType: null,
    scheduledAt: null,
    addOns: [],
    giftMessage: null,
    messengerAccount: null,
    itemDescriptions: [],
  }
  const seenAddOns = new Set<string>()
  const descriptions = new Set<string>()

  for (const item of record.items) {
    let inCardMessage = false
    const cardMessageLines: string[] = []

    for (const rawLine of item.details.split(/\r?\n/)) {
      const line = rawLine.trim()
      if (!line) continue

      const recipientMatch = !inCardMessage
        ? line.match(/Recipient:\s*([^·\n]+?)\s*·\s*([^\n]+)/i)
        : line.match(/^Recipient:\s*([^·\n]+?)\s*·\s*([^\n]+)$/i)
      if (recipientMatch) {
        parsed.recipientName ??= recipientMatch[1].trim()
        parsed.recipientContactNumber ??= recipientMatch[2].trim()
      }

      if (inCardMessage) {
        if (/^Messenger:\s*https?:\/\//i.test(line)) {
          inCardMessage = false
          parsed.messengerAccount ??= line.replace(/^Messenger:\s*/i, '').trim()
          continue
        }
        if (/^Recipient:\s*[^·\n]+·/i.test(line)) {
          inCardMessage = false
          continue
        }
        cardMessageLines.push(line)
        continue
      }

      if (/^Buyer:\s*/i.test(line)) {
        continue
      }
      if (/^Recipient:\s*/i.test(line)) {
        continue
      }
      if (/^Fulfillment:\s*/i.test(line)) {
        parsed.fulfillmentType ??= line.replace(/^Fulfillment:\s*/i, '').trim()
        continue
      }
      if (/^Scheduled:\s*/i.test(line)) {
        parsed.scheduledAt ??= line.replace(/^Scheduled:\s*/i, '').trim()
        continue
      }
      if (/^Delivery address:\s*/i.test(line)) {
        parsed.deliveryAddress ??= line.replace(/^Delivery address:\s*/i, '').trim()
        continue
      }
      if (/^Add-on:\s*/i.test(line)) {
        const addOn = line.replace(/^Add-on:\s*/i, '').trim()
        if (addOn && !seenAddOns.has(addOn)) {
          seenAddOns.add(addOn)
          parsed.addOns.push(addOn)
        }
        continue
      }
      if (/^Card message:\s*/i.test(line)) {
        const message = line.replace(/^Card message:\s*/i, '').trim()
        if (/^Recipient:/i.test(message)) {
          inCardMessage = false
        } else {
          inCardMessage = true
          if (message) cardMessageLines.push(message)
        }
        continue
      }
      if (/^Messenger:\s*/i.test(line)) {
        parsed.messengerAccount ??= line.replace(/^Messenger:\s*/i, '').trim()
        continue
      }

      descriptions.add(line)
    }

    if (!parsed.giftMessage && cardMessageLines.length > 0) {
      parsed.giftMessage = cardMessageLines.join('\n')
    }
  }

  parsed.itemDescriptions = [...descriptions]
  return parsed
}

export function formatPhilippineDateKey(date: Date): string {
  return date.toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' })
}
