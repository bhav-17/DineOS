# Order support requests

Customers can report a problem with one order: a missing or incorrect item, a delay, a payment concern, or something else. Staff triage the report, and the customer follows its status on the order page.

This is separate from feedback (a rating after the meal) and alerts (operational signals). A support request never changes an order, a payment or a refund. Refunds are still made in **Admin → Payments**.

## Rules

| Rule | Where it is enforced |
|---|---|
| Only someone who can view the order can report on it: the same table session, account or guest session | `rpc_create_support_request` |
| Completed and cancelled orders accept reports for 24 hours. Cancelled orders accept only payment concerns | `rpc_create_support_request`, mirrored by `reportableCategories()` for the form |
| One unresolved request per problem type and order | Unique index |
| Sending the same report again with the same `idempotencyKey` returns the first one | `rpc_create_support_request` |
| 6 submissions per customer in 10 minutes | `RATE_LIMIT_POLICIES.supportRequest` |
| Active owners, managers and floor staff can handle requests. Floor staff can only assign unassigned requests to themselves | Routes and `rpc_update_support_request` |
| A change based on an outdated version is refused with 409 | `rpc_update_support_request` |

Everyone at the same table can view the table's orders, so they also see reports on them.

## Status

`OPEN` → `IN_PROGRESS` (assigned or answered) → `RESOLVED`. Staff can reopen a resolved request, which makes it `OPEN` again.

## What the customer can see

`support_request_events` holds the history. The customer API selects only rows with `is_public = true` and never returns staff names, the assignee or internal notes. A table constraint stops notes and assignments from being public. Browsers cannot read either table directly, so both screens poll the API every 15 seconds.

## Audit log and notifications

Every action writes a `SUPPORT_REQUEST_*` row to `staff_audit_logs` in the same transaction, without message text. Staff get an in-app notification for a new request. Signed-in customers get one for replies, resolution and reopening. Guests see updates on the order page.

## Rollout

Apply `supabase/migrations/00030_order_support_requests.sql` before deploying the application code. It only adds tables, an index on `orders` and functions, and needs no backfill.
