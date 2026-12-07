-- The checkout route and both payment webhooks record a declined
-- authorization as orders.status = 'payment_failed', but the
-- orders_status_check created with the table never listed that
-- value — so the decline write was rejected by the CHECK constraint
-- and the order stayed in 'pending_payment' after a decline (the
-- success page's payment_failed branch could never trigger from a
-- real decline). Add the status the code already writes.
ALTER TABLE public."orders" DROP CONSTRAINT IF EXISTS "orders_status_check";
ALTER TABLE public."orders" ADD CONSTRAINT "orders_status_check" CHECK ((status = ANY (ARRAY['pending_payment'::text, 'paid'::text, 'payment_failed'::text, 'fulfilling'::text, 'shipped'::text, 'delivered'::text, 'refunded'::text, 'cancelled'::text])));
