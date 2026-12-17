# AAACanteen database (PostgreSQL + Drizzle)

Source of truth: `backend/src/db/schema.ts`. Migrations: `backend/drizzle/`.

```mermaid
erDiagram
  colleges ||--o| college_themes : has
  colleges ||--o{ departments : has
  colleges ||--o{ canteens : has
  colleges ||--o{ users : has
  colleges ||--o{ food_categories : has
  colleges ||--o{ suppliers : has
  users ||--o{ user_roles : granted
  roles ||--o{ user_roles : defines
  users ||--o{ staff_canteen_permissions : "per-canteen rights"
  canteens ||--o{ staff_canteen_permissions : scopes
  canteens ||--o{ food_items : sells
  food_categories ||--o{ food_items : groups
  canteens ||--o{ daily_menus : publishes
  daily_menus ||--o{ daily_menu_items : lists
  food_items ||--o{ daily_menu_items : appears
  canteens ||--o{ orders : receives
  users ||--o{ orders : places
  orders ||--o{ order_items : contains
  food_items ||--o{ order_items : ordered
  orders ||--o{ station_orders : "kitchen/counter"
  orders ||--o{ payments : paid_by
  orders ||--|| collection_tokens : "one token"
  orders ||--o{ collection_logs : attempts
  canteens ||--o{ ingredients : stocks
  food_items ||--o{ recipes : uses
  ingredients ||--o{ recipes : in
  ingredients ||--o{ inventory_batches : received
  canteens ||--o{ daily_stock_entries : records
  canteens ||--o{ stock_transactions : ledger
  suppliers ||--o{ purchase_orders : supplies
  purchase_orders ||--o{ purchase_order_items : lines
  orders ||--o{ feedback : reviewed
  users ||--o{ notifications : receives
  colleges ||--o{ audit_logs : audited
```

## Isolation rules
- Every canteen-level row hangs off `canteens.id`, every canteen off `colleges.id`.
- Backend checks (`canteenAccess`) load the canteen from the *record being touched* (not from client input) and compare its college and the staff member's per-canteen permission row.

## Concurrency
- Stock reservation: `UPDATE food_items SET available_qty = available_qty - :q WHERE id=:id AND available_qty >= :q` inside one transaction; zero rows updated aborts the whole order.
- Token collection: row lock on `collection_tokens` (`FOR UPDATE`), then `UPDATE ... WHERE status='ACTIVE'`.
- Stock history (`daily_stock_entries`, `stock_transactions`) is append-only.
