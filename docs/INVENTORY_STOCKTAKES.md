# Inventory stocktakes

Owners and managers count what is on the shelf at `/admin/inventory/stocktakes`, review the differences, and post them to stock.

## Steps

| State | Shown as | What can happen |
| --- | --- | --- |
| `DRAFT` | Counting | Save counts and notes, submit, cancel |
| `SUBMITTED` | Ready to post | Post, go back to counting, cancel |
| `POSTED` | Posted | Nothing. Correct a mistake with a stock adjustment or a new stocktake |
| `CANCELLED` | Cancelled | Nothing. Stock was never changed |

Starting covers all active ingredients or a chosen set. The schema has no storage locations, so a stocktake cannot be limited to one; choose the ingredients instead. A restaurant can have one open stocktake at a time, because two of them could post the same missing stock twice.

## What a count is compared with

- `snapshot_quantity` is the stock on hand when the stocktake started. All lines are read in one statement and it never changes.
- `expected_quantity` is the stock on hand when the line was last counted. Without this, a dish sold between the start and the count would look like missing stock.
- The variance is counted minus expected. Counts should therefore be entered as they are made: the screen saves each one when the field is left.

Changing only a note does not move the comparison. Ingredients without a count are left alone when posting.

## Large differences

A difference is large when it is at least 10% of the expected quantity, or worth at least ₹500 at the ingredient's cost when the stocktake started. The database calculates this (`stocktake_lines.is_material`) and refuses to post it without confirmation. Cost figures are estimates and are not written to any report.

## Posting

- Posting adds the **difference** to the current balance. It never sets the balance to the counted number, so sales and deliveries after the count keep their effect.
- Every difference becomes one `ADJUSTMENT` movement through `internal_adjust_inventory_stock`, with the usual batch allocation, audit entry and alert handling. `stocktake_lines.movement_id` links to it.
- All of it is one transaction. If one ingredient would drop below zero, nothing is posted and the error names it.
- Stock rows are locked up front with `NOWAIT`. If an order is changing one of them at that moment, posting answers 409 and can be tried again, instead of risking a deadlock with the order.
- Posting an already posted stocktake answers with its state and moves nothing.

## Stale screens and access

Each line has a `version`, checked when a count is saved, so two people cannot overwrite each other's count of the same ingredient. The stocktake has its own `version`, checked by every submit, reopen, post and cancel.

Reading needs `INVENTORY_VIEW` and changing needs `INVENTORY_MANAGE`, for owners and managers only. The database functions check the member, role and restaurant again. Browser roles have no access to the tables.

## Rollout

Apply `00031_inventory_stocktakes.sql` after `00025_ingredient_batch_expiry.sql` and before deploying the application code. It only adds tables and functions. To roll back, deploy the previous application code; the tables can stay.
