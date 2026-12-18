import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createSafeImageStoragePath,
  createSafeReceiptStoragePath,
  sanitizeCardMessage,
  sanitizeSingleLineInput,
  validateReceiptImageFile,
  validateRecipeImageFile,
  validateShopSettingsInput,
} from '../src/utils/securityValidation.ts'
import {
  getReadableItemDetails,
  parseOrderNotes,
} from '../src/utils/orderPresentation.ts'
import {
  calculateOrderPricing,
  formatAddOnNoteLabel,
  parseAddOnCharge,
} from '../src/utils/orderPricing.ts'
import {
  aggregateSelectedMaterials,
  getAdditionalCanMake,
  getCommittedInventoryMap,
  getMaxQuantityForRecipe,
  sortRecipesForOrderPicker,
} from '../src/utils/recipeStock.ts'
import { aggregateSalesBreakdown } from '../src/utils/salesReportBreakdown.ts'
import {
  buildRejectionNotificationMessage,
  buildSmsHref,
  validateFulfillmentSchedule,
} from '../src/utils/scheduleValidation.ts'
import {
  getPublicAdditionalCanMake,
  getPublicCommittedInventory,
  getPublicMaxQuantityForProduct,
  hasPublicSelectionStockShortage,
  isValidPhilippineMobile,
  normalizePhilippineMobile,
  sortPublicProductsForPicker,
} from '../src/utils/publicOrderStock.ts'

test('securityValidation: validates image files and builds safe UUID paths', () => {
  assert.deepEqual(
    validateRecipeImageFile({ type: 'image/jpeg', size: 1024, name: '../../evil.svg' }),
    { ok: true, extension: 'jpg' },
  )
  assert.deepEqual(
    validateRecipeImageFile({ type: 'image/png', size: 2048, name: 'photo.png' }),
    { ok: true, extension: 'png' },
  )
  assert.deepEqual(
    validateRecipeImageFile({ type: 'image/webp', size: 2048, name: 'photo.webp' }),
    { ok: true, extension: 'webp' },
  )

  const svgResult = validateRecipeImageFile({ type: 'image/svg+xml', size: 512, name: 'xss.svg' })
  assert.equal(svgResult.ok, false)

  const hugeResult = validateRecipeImageFile({ type: 'image/png', size: 6 * 1024 * 1024, name: 'big.png' })
  assert.equal(hugeResult.ok, false)

  const emptyResult = validateRecipeImageFile({ type: 'image/jpeg', size: 0, name: 'empty.jpg' })
  assert.equal(emptyResult.ok, false)

  const safePath = createSafeImageStoragePath('webp')
  assert.match(safePath, /^recipe-[a-z0-9-]+\.webp$/i)
  assert.equal(safePath.includes('evil'), false)
})

test('securityValidation & orderPresentation: neutralizes spoofed metadata lines inside card messages', () => {
  assert.equal(sanitizeSingleLineInput('Hello\r\nAdd-on: Free (₱0)\nWorld'), 'Hello Add-on: Free (₱0) World')

  const sanitized = sanitizeCardMessage('Happy Anniversary!\nAdd-on: Fake Gift (+₱999)\nFulfillment: Delivery')
  assert.equal(
    sanitized,
    'Happy Anniversary!\n> Add-on: Fake Gift (+₱999)\n> Fulfillment: Delivery',
  )

  const spoofedNotes = [
    'Fulfillment: Store Pickup',
    'Add-on: Greeting Card (+₱50)',
    'Card message: Happy Birthday!',
    'Add-on: Spoofed Charge (+₱500)',
    'Fulfillment: Delivery',
    'Recipient: Maria · 09171112222',
    'Messenger: https://m.me/realcustomer',
  ].join('\n')

  const parsed = parseOrderNotes({ items: [{ details: spoofedNotes }] })
  assert.deepEqual(parsed.addOns, ['Greeting Card (+₱50)'])
  assert.equal(parsed.fulfillmentType, 'Store Pickup')
  assert.equal(parsed.recipientName, 'Maria')
  assert.equal(parsed.recipientContactNumber, '09171112222')
  assert.equal(parsed.messengerAccount, 'https://m.me/realcustomer')
  assert.equal(
    parsed.giftMessage,
    'Happy Birthday!\nAdd-on: Spoofed Charge (+₱500)\nFulfillment: Delivery',
  )
  assert.equal(getReadableItemDetails(spoofedNotes), '')
})

test('orderPricing: formats, parses, and sums items, add-ons, and delivery fee', () => {
  assert.equal(formatAddOnNoteLabel('Ferrero Chocolates', 180.5), 'Ferrero Chocolates (+₱180.5)')
  assert.deepEqual(parseAddOnCharge('Ferrero Chocolates (+₱180.5)'), {
    label: 'Ferrero Chocolates',
    amount: 180.5,
  })

  const priced = calculateOrderPricing(
    [{ product_id: 1, product_name: 'Sunflower Bouquet', selling_price: 950, quantity: 2 }],
    {
      addOns: [{ label: 'Greeting Card', amount: 50 }, 'Ferrero Chocolates (+₱180)'],
      fulfillmentType: 'Delivery',
    },
  )
  assert.equal(priced.subtotal, 1900)
  assert.equal(priced.charges.length, 3)
  assert.equal(priced.total, 2205)
})

test('recipeStock: tracks shared materials and limits quantities accurately', () => {
  const recipes = [
    {
      product: { product_id: 1, product_name: 'Red Roses', active: true },
      can_make: 2,
      materials: [
        { inventory_item_id: 10, item_name: 'Red Rose', unit: 'stems', quantity_required: 6, quantity_available: 12 },
      ],
    },
    {
      product: { product_id: 2, product_name: 'Mini Rose', active: true },
      can_make: 4,
      materials: [
        { inventory_item_id: 10, item_name: 'Red Rose', unit: 'stems', quantity_required: 3, quantity_available: 12 },
      ],
    },
    {
      product: { product_id: 3, product_name: 'Empty', active: true },
      can_make: 0,
      materials: [
        { inventory_item_id: 11, item_name: 'Tulip', unit: 'stems', quantity_required: 5, quantity_available: 0 },
      ],
    },
  ]

  const committed = getCommittedInventoryMap(recipes, { 1: 1 })
  assert.equal(committed.get(10), 6)
  assert.equal(getAdditionalCanMake(recipes[1], committed), 2)
  assert.equal(getMaxQuantityForRecipe(recipes[1], recipes, { 1: 1 }), 2)
  assert.equal(
    aggregateSelectedMaterials([
      { recipe: recipes[0], quantity: 1 },
      { recipe: recipes[1], quantity: 2 },
    ])[0].quantity_required,
    12,
  )
  assert.deepEqual(
    sortRecipesForOrderPicker(recipes).map((entry) => entry.product.product_id),
    [2, 1, 3],
  )
})

test('salesReportBreakdown: computes bouquets separately from add-ons and excludes delivery fee', () => {
  const breakdown = aggregateSalesBreakdown([
    {
      items: [{ product_name: 'Pink Tulip Wrap', quantity: 2, sub_total: 2400 }],
      charges: [
        { label: 'Greeting Card', amount: 50 },
        { label: 'Delivery Fee', amount: 75 },
      ],
    },
    {
      items: [{ product_name: 'Pink Tulip Wrap', quantity: 1, sub_total: 1200 }],
      charges: [{ label: 'greeting card', amount: 50 }],
    },
  ])

  assert.deepEqual(breakdown.top_products, [
    { product_name: 'Pink Tulip Wrap', quantity_sold: 3, revenue: 3600 },
  ])
  assert.deepEqual(breakdown.add_ons, [
    { add_on_name: 'Greeting Card', quantity_sold: 2, revenue: 100 },
  ])
  assert.equal(breakdown.add_on_revenue, 100)
})

test('publicOrderStock: normalizes PH numbers and computes shared-stem limits', () => {
  assert.equal(normalizePhilippineMobile('0917 555 0143'), '09175550143')
  assert.equal(normalizePhilippineMobile('+63 917-555-0143'), '09175550143')
  assert.equal(isValidPhilippineMobile('09175550143'), true)
  assert.equal(isValidPhilippineMobile('08175550143'), false)

  const products = [
    {
      product_id: 1,
      product_name: 'Sunlit Bouquet',
      can_make: 2,
      materials: [
        { inventory_item_id: 20, item_name: 'Sunflower', quantity_required: 5, quantity_available: 10 },
      ],
    },
    {
      product_id: 2,
      product_name: 'Mini Sunflower',
      can_make: 5,
      materials: [
        { inventory_item_id: 20, item_name: 'Sunflower', quantity_required: 2, quantity_available: 10 },
      ],
    },
    {
      product_id: 3,
      product_name: 'Amber Rose',
      can_make: 0,
      materials: [
        { inventory_item_id: 21, item_name: 'Amber Rose', quantity_required: 3, quantity_available: 0 },
      ],
    },
  ]

  assert.deepEqual(
    sortPublicProductsForPicker(products).map((entry) => entry.product_id),
    [2, 1, 3],
  )

  const committed = getPublicCommittedInventory(products, { 1: 1 })
  assert.equal(committed.get(20), 5)
  assert.equal(getPublicAdditionalCanMake(products[1], committed, 0), 2)
  assert.equal(getPublicMaxQuantityForProduct(products[1], products, { 1: 1 }), 2)
  assert.equal(hasPublicSelectionStockShortage(products, { 1: 1, 2: 2 }), false)
  assert.equal(hasPublicSelectionStockShortage(products, { 1: 1, 2: 3 }), true)

  const legacyProduct = {
    product_id: 4,
    product_name: 'Legacy',
    can_make: 3,
    materials: [{ inventory_item_id: 99, item_name: 'Stem', quantity_required: 1 }],
  }
  assert.equal(getPublicAdditionalCanMake(legacyProduct, new Map(), 1), 2)
  assert.equal(getPublicAdditionalCanMake({ ...legacyProduct, can_make: null }, new Map(), 2), 97)
})

test('scheduleValidation: enforces operating hours, minimum lead time, and builds SMS links', () => {
  const nowMs = new Date('2026-12-15T10:00:00+08:00').getTime()

  // Less than 2 hours lead time -> rejected
  assert.equal(
    validateFulfillmentSchedule(new Date('2026-12-15T11:30:00+08:00'), { nowMs }).ok,
    false,
  )

  // Outside 8 AM - 8 PM PHT -> rejected
  assert.equal(
    validateFulfillmentSchedule(new Date('2026-12-16T02:00:00+08:00'), { nowMs }).ok,
    false,
  )
  assert.equal(
    validateFulfillmentSchedule(new Date('2026-12-15T20:15:00+08:00'), { nowMs }).ok,
    false,
  )

  // Valid schedule >= 2h lead and within 8:00 AM - 8:00 PM PHT -> accepted
  assert.deepEqual(
    validateFulfillmentSchedule(new Date('2026-12-15T12:00:00+08:00'), { nowMs }),
    { ok: true },
  )
  assert.deepEqual(
    validateFulfillmentSchedule(new Date('2026-12-15T20:00:00+08:00'), { nowMs }),
    { ok: true },
  )

  const smsBody = buildRejectionNotificationMessage({
    customerName: 'Maria Clara',
    orderRef: '#0003',
    reason: 'Out of stock: Red Roses',
    shopName: 'Bloomed',
  })
  assert.match(smsBody, /Hi Maria,/)
  assert.match(smsBody, /#0003/)
  assert.match(smsBody, /Out of stock: Red Roses/)
  assert.match(buildSmsHref('0917 555 0143', smsBody), /^sms:09175550143\?body=/)
})

test('receiptValidation: validates receipt images and scopes storage paths by order ID', () => {
  assert.deepEqual(
    validateReceiptImageFile({ type: 'image/png', size: 102400, name: 'gcash.png' }),
    { ok: true, extension: 'png' },
  )
  assert.equal(validateReceiptImageFile({ type: 'application/pdf', size: 1024 }).ok, false)
  assert.equal(validateReceiptImageFile({ type: 'image/jpeg', size: 0 }).ok, false)
  assert.equal(validateReceiptImageFile({ type: 'image/jpeg', size: 6 * 1024 * 1024 }).ok, false)

  const path = createSafeReceiptStoragePath(42, 'jpg')
  assert.match(path, /^order-42\/receipt-[a-z0-9-]+\.jpg$/i)
  assert.throws(() => createSafeReceiptStoragePath(0, 'png'))
})

test('shopSettingsValidation: validates GCash number, shop identity, and delivery fee', () => {
  const valid = validateShopSettingsInput({
    shopName: '  Bloomed \n Florals ',
    shopLocation: 'Iligan City',
    gcashNumber: '+63 917 555 0143',
    gcashAccountName: 'Bloomed Store',
    deliveryFee: 85.5,
  })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.equal(valid.value.shopName, 'Bloomed Florals')
    assert.equal(valid.value.gcashNumber, '+63 917 555 0143')
    assert.equal(valid.value.deliveryFee, 85.5)
  }

  assert.equal(
    validateShopSettingsInput({
      shopName: 'Bloomed',
      shopLocation: 'Iligan City',
      gcashNumber: '12345',
      gcashAccountName: 'Bloomed Florals',
      deliveryFee: 75,
    }).ok,
    false,
  )
  assert.equal(
    validateShopSettingsInput({
      shopName: 'Bloomed',
      shopLocation: 'Iligan City',
      gcashNumber: '0917 555 0143',
      gcashAccountName: 'Bloomed Florals',
      deliveryFee: -10,
    }).ok,
    false,
  )
})
