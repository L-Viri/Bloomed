export const ALLOWED_RECIPE_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const

export const MAX_RECIPE_IMAGE_BYTES = 5 * 1024 * 1024

export type RecipeImageExtension = 'jpg' | 'png' | 'webp'

const EXTENSION_BY_MIME: Record<(typeof ALLOWED_RECIPE_IMAGE_TYPES)[number], RecipeImageExtension> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

const STRUCTURED_METADATA_LINE =
  /^(Buyer:|Recipient:|Fulfillment:|Scheduled:|Delivery address:|Add-on:|Card message:|Messenger:)/i

function validateUploadedImageFile(
  file: { type: string; size: number; name?: string },
  messages: { typeError: string; emptyError: string; sizeError: string },
): { ok: true; extension: RecipeImageExtension } | { ok: false; error: string } {
  const mime = file.type.trim().toLowerCase()
  if (!(mime in EXTENSION_BY_MIME)) {
    return {
      ok: false,
      error: messages.typeError,
    }
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: messages.emptyError,
    }
  }

  if (file.size > MAX_RECIPE_IMAGE_BYTES) {
    return {
      ok: false,
      error: messages.sizeError,
    }
  }

  return {
    ok: true,
    extension: EXTENSION_BY_MIME[mime as keyof typeof EXTENSION_BY_MIME],
  }
}

export function validateRecipeImageFile(file: {
  type: string
  size: number
  name?: string
}): { ok: true; extension: RecipeImageExtension } | { ok: false; error: string } {
  return validateUploadedImageFile(file, {
    typeError: 'Upload a JPG, PNG, or WebP photo for the recipe.',
    emptyError: 'The selected image file is empty.',
    sizeError: 'Recipe photos must be 5 MB or smaller.',
  })
}

export function validateReceiptImageFile(file: {
  type: string
  size: number
  name?: string
}): { ok: true; extension: RecipeImageExtension } | { ok: false; error: string } {
  return validateUploadedImageFile(file, {
    typeError: 'Upload a JPG, PNG, or WebP screenshot of your receipt.',
    emptyError: 'The selected receipt file is empty.',
    sizeError: 'Receipt screenshots must be 5 MB or smaller.',
  })
}

function generateSafeUniqueToken(): string {
  return (
    globalThis.crypto?.randomUUID?.()
    ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  )
}

export function createSafeImageStoragePath(extension: RecipeImageExtension): string {
  return `recipe-${generateSafeUniqueToken()}.${extension}`
}

export function createSafeReceiptStoragePath(
  orderId: number,
  extension: RecipeImageExtension,
): string {
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new Error('A valid positive order ID is required to upload a receipt.')
  }
  return `order-${orderId}/receipt-${generateSafeUniqueToken()}.${extension}`
}

export interface ValidatedShopSettingsInput {
  shopName: string
  shopLocation: string
  gcashNumber: string
  gcashAccountName: string
  deliveryFee: number
}

export function validateShopSettingsInput(input: {
  shopName: string
  shopLocation: string
  gcashNumber: string
  gcashAccountName: string
  deliveryFee: number
}): { ok: true; value: ValidatedShopSettingsInput } | { ok: false; error: string } {
  const shopName = sanitizeSingleLineInput(input.shopName)
  const shopLocation = sanitizeSingleLineInput(input.shopLocation)
  const gcashNumber = sanitizeSingleLineInput(input.gcashNumber)
  const gcashAccountName = sanitizeSingleLineInput(input.gcashAccountName)
  const fee = Number(input.deliveryFee)

  if (!shopName || shopName.length > 120) {
    return { ok: false, error: 'Shop name must be between 1 and 120 characters.' }
  }
  if (!shopLocation || shopLocation.length > 120) {
    return { ok: false, error: 'Shop location must be between 1 and 120 characters.' }
  }
  if (!gcashNumber || gcashNumber.length > 40) {
    return { ok: false, error: 'Enter a valid GCash mobile number (up to 40 characters).' }
  }

  const digitsOnly = gcashNumber.replace(/\D/g, '')
  const normalizedDigits = /^639\d{9}$/.test(digitsOnly)
    ? `0${digitsOnly.slice(2)}`
    : digitsOnly
  if (!/^09\d{9}$/.test(normalizedDigits)) {
    return {
      ok: false,
      error: 'Enter a valid 11-digit Philippine GCash number starting with 09 (or +639).',
    }
  }

  if (!gcashAccountName || gcashAccountName.length > 120) {
    return { ok: false, error: 'GCash account name must be between 1 and 120 characters.' }
  }

  if (!Number.isFinite(fee) || fee < 0 || fee > 99_999) {
    return { ok: false, error: 'Delivery fee must be between ₱0 and ₱99,999.' }
  }

  return {
    ok: true,
    value: {
      shopName,
      shopLocation,
      gcashNumber,
      gcashAccountName,
      deliveryFee: Math.round(fee * 100) / 100,
    },
  }
}

export function sanitizeSingleLineInput(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

export function sanitizeCardMessage(value: string): string {
  const withoutControlChars = [...value.replace(/\r\n?/g, '\n')]
    .filter((char) => {
      const code = char.charCodeAt(0)
      return char === '\n' || char === '\t' || (code >= 0x20 && code !== 0x7f)
    })
    .join('')
    .trim()

  if (!withoutControlChars) return ''

  return withoutControlChars
    .split('\n')
    .map((line) => (STRUCTURED_METADATA_LINE.test(line.trimStart()) ? `> ${line}` : line))
    .join('\n')
}
