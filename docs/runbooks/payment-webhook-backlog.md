# Payment webhook backlog

Parents pay fees online through **their school's own gateway account** (Prompt 19). A payment is put on the fee
account **only when the gateway says it was captured**: its signed webhook to `/api/webhooks/payments/...`, or
reconciliation asking the gateway (nightly at 01:15 IST, and "Reconcile now" on the console's Day-end tab). The
browser coming back with "success" is never proof. So if webhooks stop arriving, payments are not lost: they are
late, and reconciliation records them.

## How you notice

- Parents say "I paid but it still shows due". The office sees "Payment being confirmed" on the account, and a new
  online payment for that account is refused for the order's half hour (`409 payment_pending`).
- The office's reconciliation view (Fees → Day-end → online payments; API `GET /api/v1/fees/online/reconciliation`)
  lists **mismatches**: a payment held for review, one the gateway doesn't know, one not settled after 3 days.

## How to check

1. Is the gateway itself up? The provider's status page (for Razorpay: status.razorpay.com).
2. Are webhooks reaching us? In the API log **[not run]**:
   ```sh
   aws logs tail /school-os/production/app --region ap-south-1 --since 1h --filter-pattern '"webhooks/payments"'
   ```
   Requests answered 401/403 mean a signature that didn't check: the school's webhook secret in the gateway's
   dashboard differs from the one saved in Settings → Integrations → Payment gateway. 429 means more than 600 a minute from one
   address (the rate limit).
3. The gateway's dashboard (the school's own login) shows webhook delivery attempts and their responses.

## What to do

- **The gateway is down:** nothing on our side. Tell schools payments will confirm when it recovers.
- **Webhooks are refused (signature):** the school's admin re-enters the webhook secret (Settings → Integrations →
  Payment gateway, then Test). Then the accountant presses **Reconcile now** (Fees → Day-end): every payment the
  gateway captured meanwhile is recorded, each exactly once, however often it is reported.
- **Our API was down:** the gateway retries its webhooks for a while; anything still missing is picked up by
  "Reconcile now" or the nightly run.
- **A held payment** (a mismatch the office must decide): the accountant posts it to the account as the gateway
  captured it, or dismisses it with a note (needs `finance.approve`). Never record it by hand at the counter as
  well: that would collect twice.

**Escalate** if reconciliation itself fails (the Day-end tab shows the error), or money looks recorded twice.
