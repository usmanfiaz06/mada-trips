-- Repair supplier payments stranded at 'pending_approval' even though their approval request was already
-- approved. Cause: when a director records a supplier cost, createApproval approves it on the director's own
-- authority and runs finalizeSupplierPayment immediately — but finalize used to look the row up by approval_id,
-- which recordSupplierPayment only sets AFTER createApproval returns. So finalize found nothing, the payment
-- stayed 'pending_approval', the booking never flipped to paid, and the card read "waiting for a director to
-- approve" forever. The code now locates the row by booking; this heals the rows already stranded.

-- 1) Partner-fronted costs owe the fronting partner once settled — add the missing ledger entry (idempotent).
INSERT INTO ledger_entries (partner_id, type, amount, description, source_type, source_id, entry_date, created_by)
SELECT sp.partner_id, 'expense', sp.amount,
       'Supplier cost for ' || COALESCE(b.ref, 'booking') || ' · ' || sp.supplier,
       'supplier', sp.booking_id, sp.paid_on, ar.requested_by
FROM supplier_payments sp
JOIN approval_requests ar ON ar.id = sp.approval_id AND ar.status = 'approved'
LEFT JOIN bookings b ON b.id = sp.booking_id
WHERE sp.status = 'pending_approval' AND sp.source = 'partner' AND sp.partner_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM ledger_entries le
    WHERE le.source_type = 'supplier' AND le.source_id = sp.booking_id AND le.type = 'expense'
  );

-- 2) Settle every supplier payment whose approval is approved but which is still marked pending.
UPDATE supplier_payments sp SET status = 'settled'
FROM approval_requests ar
WHERE ar.id = sp.approval_id AND ar.status = 'approved' AND sp.status = 'pending_approval';

-- 3) A booking with a settled supplier payment is, by definition, paid — repair any left marked unpaid.
UPDATE bookings b SET supplier_paid = true, updated_at = now()
WHERE b.supplier_paid = false
  AND EXISTS (SELECT 1 FROM supplier_payments sp WHERE sp.booking_id = b.id AND sp.status = 'settled');
