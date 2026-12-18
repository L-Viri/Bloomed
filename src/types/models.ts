export interface Customer {
  customer_id: number
  first_name: string
  last_name: string
  contact_number: string | null
  email: string | null
  messenger_account: string | null
}

export interface Staff {
  staff_id: number
  first_name: string
  last_name: string
  role: string
  contact_number: string | null
  email: string | null
  messenger_account: string | null
}

export interface Product {
  product_id: number
  product_name: string
  product_type: string
  selling_price: number
  product_desc: string
  image_url?: string | null
  active: boolean
}

export interface InventoryItem {
  inventory_item_id: number
  item_name: string
  category: string
  unit: string
  quantity_available: number
  reorder_level: number
  unit_cost?: number
  typical_shelf_life_days?: number | null
}

export interface CustomerOrder {
  order_id: number
  customer_id: number
  order_date: string
  order_status: string
  total_amount: number
  payment_deadline: string
  delivered_at: string | null
  rejection_reason?: string | null
  public_reference?: string | null
}

export interface OrderItem {
  order_item_id: number
  order_id: number
  product_id: number
  quantity: number
  unit_price: number
  sub_total: number
  customization_notes: string | null
}

export interface ProductMaterial {
  product_id: number
  inventory_item_id: number
  quantity_required: number
}

export interface InventoryTransaction {
  transaction_id: number
  inventory_item_id: number
  staff_id: number
  order_id: number | null
  transaction_type: string
  quantity_changed: number
  transaction_date: string
  remaining_quantity?: number | null
  expires_at?: string | null
}

export interface Fulfillment {
  fulfillment_id: number
  order_id: number
  handled_by_staff_id: number
  fulfillment_type: string
  fulfillment_status: string
  delivery_address: string | null
  fulfillment_date: string | null
}

export interface Payment {
  payment_id: number
  order_id: number
  verified_by_staff_id: number | null
  amount: number
  payment_method: string
  payment_status: string
  paid_at: string
  receipt_image_path?: string | null
  receipt_uploaded_at?: string | null
}

export interface WasteLog {
  waste_log_id: number
  staff_id: number
  log_date: string
  log_notes: string | null
}

export interface WasteLogItem {
  waste_log_item_id: number
  waste_log_id: number
  inventory_item_id: number
  quantity_wasted: number
  waste_reason: string
  source_transaction_id?: number | null
  source_opening_stock?: boolean
}
