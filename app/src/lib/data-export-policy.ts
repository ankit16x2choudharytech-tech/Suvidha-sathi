export const EXPORT_TABLES = [
  "branches", "business_settings", "cashier_shifts", "complaint_events", "customer_complaints",
  "customer_marketing_consents", "department_task_events", "department_tasks", "discount_requests",
  "group_order_items", "group_order_sessions", "guest_folio_charges", "guest_folio_payments",
  "guest_game_moves", "guest_game_rooms", "guest_ludo_events", "guest_ludo_rooms",
  "guest_memory_events", "guest_memory_rooms", "guest_stays", "hotel_reservations", "hotel_rooms",
  "inventory_ingredients", "inventory_purchase_items", "inventory_purchases", "inventory_settings",
  "inventory_stock_levels", "inventory_stock_movements", "inventory_suppliers", "inventory_units",
  "invoices", "loyalty_coupon_branches", "loyalty_coupon_redemptions", "loyalty_coupons",
  "loyalty_ledger", "loyalty_rewards", "manual_payment_transactions", "menu_categories",
  "menu_item_recipes", "menu_items", "notifications", "notification_preferences", "order_inventory_requirements",
  "order_items", "order_status_events", "orders", "payment_gateway_webhook_events", "payment_transactions",
  "razorpay_payment_attempts", "razorpay_refunds", "razorpay_settlement_recon_rows",
  "razorpay_settlement_recon_runs", "restaurant_booking_settings", "restaurant_reservation_events",
  "restaurant_reservations", "restaurant_waitlist_entries", "restaurant_waitlist_events", "service_points",
  "service_requests", "staff_attendance", "staff_handovers", "staff_hr_events", "staff_leave_requests",
  "staff_profiles", "staff_work_shifts", "subscription_events", "subscription_upgrade_requests",
  "tenant_memberships", "tenant_subscriptions", "audit_logs",
] as const;

export const EXCLUDED_COLUMNS = new Set([
  "token_hash", "qr_token_hash", "customer_key_hash", "credentials_ciphertext", "code_hash",
  "request_hash", "idempotency_key", "join_code", "provider_order_id", "provider_payment_id",
]);
