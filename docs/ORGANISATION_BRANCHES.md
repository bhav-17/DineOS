# Organisation branches

An organisation groups restaurant branches under one owner. A branch is a
restaurant row, so menus, categories, tables, QR codes, staff, opening hours,
settings, orders, customers, reservations and inventory stay scoped to that
branch through the existing `restaurant_id` tenant key. Nothing is shared or
copied between branches, and there is no centralised inventory.

## How it works

- Registering a restaurant creates an organisation and its first branch in one
  transaction.
- Existing restaurants are backfilled into their own organisation, owned by
  their earliest active owner. A restaurant missed by the backfill is claimed
  by its active owner the first time they open Branches.
- The organisation owner adds branches from **Admin → Branches**. A new branch
  starts empty with only the owner as a member. Switch to it to add its menu,
  tables, staff, hours and settings.
- Switching uses the existing active restaurant selection, which requires an
  active membership on the target branch. Staff only see and switch between
  branches they are assigned to.
- Consolidated analytics aggregate each authorised branch separately with its
  own timezone, then combine the results. A manager assigned to one branch
  only ever contributes that branch.
- The owner can deactivate a branch, except while it has active dining
  sessions or when it is the last active branch. Deactivated branches keep
  their history and can be reactivated.
- Ownership transfer needs the new owner to already have a DineOS account.
  They become an active owner member of every branch and the previous owner
  becomes a manager on each branch. Individual staff assignments do not move.

## Permissions

| Action | Who |
| --- | --- |
| View branches and consolidated analytics | Owner, or manager for assigned branches with analytics access |
| Switch branch | Anyone with an active membership on that branch |
| Create, activate or deactivate a branch | Organisation owner |
| Transfer ownership | Organisation owner |

Every mutation runs in a service role only RPC that rechecks organisation
ownership server side and writes a staff audit log entry. The client never
supplies an organisation id. The server resolves it from the active branch.

## Rollout

The schema change lives in `docs/pending-migrations/organisation_branches.sql`
until its migration version is confirmed in issue #85. Issue #85 lists 00054
as next available, but that version must be confirmed for this feature before
the file moves into `supabase/migrations/`. Apply the migration before
deploying the matching application code, because branch screens read
`restaurants.organisation_id` and the `organisations` table.

Out of scope for this change: franchise billing, subscription management,
shared base menus with per branch overrides, and centralised inventory
sharing. Each branch menu is independent, as the issue specifies.
