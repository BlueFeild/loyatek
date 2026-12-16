-- فهارس ناقصة (OPS-R-16): قوائم الحجوزات + الـ jobs الدورية. فهارس بس - مفيش تغيير في أي بيانات
CREATE INDEX IF NOT EXISTS "bookings_tenantId_date_idx" ON "bookings"("tenantId", "date");
CREATE INDEX IF NOT EXISTS "bookings_paymentStatus_createdAt_idx" ON "bookings"("paymentStatus", "createdAt");
CREATE INDEX IF NOT EXISTS "subscription_orders_status_createdAt_idx" ON "subscription_orders"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "store_orders_paymentStatus_createdAt_idx" ON "store_orders"("paymentStatus", "createdAt");
CREATE INDEX IF NOT EXISTS "seat_orders_paymentStatus_createdAt_idx" ON "seat_orders"("paymentStatus", "createdAt");
CREATE INDEX IF NOT EXISTS "platform_events_createdAt_idx" ON "platform_events"("createdAt");
