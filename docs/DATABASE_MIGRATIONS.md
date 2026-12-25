# Supabase migration policy

DineOS uses version-prefixed SQL files in `supabase/migrations/`.

## Adding a migration

1. Start from the latest `main` branch.
2. Choose a five-digit version greater than the highest version currently on `main`.
3. Use a descriptive snake-case filename, for example
   `00021_add_example_setting.sql`.
4. Never reuse a version, even if an earlier migration was abandoned. Gaps are
   intentional and safe; duplicate versions are not.
5. Keep the migration focused. Avoid changing unrelated tables or rewriting
   existing data unless the migration explicitly requires it.
6. Validate the migration against a fresh local PostgreSQL/Supabase database
   and run the repository checks before opening the PR.

CI checks that filenames are valid, versions are unique, and every newly added
migration is newer than the latest migration on the PR base branch. This
prevents two concurrently developed PRs from silently introducing conflicting
versions or inserting a new migration behind the deployed schema history.

## Immutability and deployment

- Once a migration has been applied to any shared or production database, its
  filename and contents are immutable.
- Do not edit or rename an applied migration to resolve a conflict. Create a
  new forward-only migration with a new version instead.
- Apply migrations once, in ascending version order, through the normal
  Supabase migration workflow. Do not manually replay a migration already
  recorded in Supabase's migration history.
- If an unapplied migration is renumbered before deployment, update every
  filename reference in documentation and PR instructions in the same change.
- For a migration that changes data, preserve historical facts. Do not infer
  historical values from mutable current-state rows when no original snapshot
  exists; represent unavailable historical values as unavailable.

## Current coordinated pending sequence

The open feature PRs were assigned the following versions after `00014`:

| Version | PR | Feature |
|---|---:|---|
| `00015` | #89 | Inventory wastage reporting |
| `00016` | #92 | Configurable pricing rules |
| `00017` | #87 | Scheduled menu availability |
| `00018` | #88 | Staff attendance |
| `00019` | #91 | Staff notification preferences |
| `00020` | #86 | Menu cost target |

These migrations modify independent schema areas. The sequence is for unique,
ordered deployment numbering and does not itself create feature dependencies.
