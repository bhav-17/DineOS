## Example exchanges

These examples use fictional identifiers and show selected response fields. Actual responses may contain additional fields.

### Customer order

```http
POST /api/customer/orders
Content-Type: application/json

{
  "items": [
    { "menuItemId": "00000000-0000-4000-8000-000000000001", "quantity": 2 }
  ],
  "paymentMethod": "CASH"
}
```

A successful creation returns 201 with an order object, for example

```json
{ "order": { "id": "00000000-0000-4000-8000-000000000002", "status": "PLACED" } }
```

Outside the restaurant's opening hours a new order returns 409 and nothing is created. Repeating a completed submission with its original idempotency key still returns that order with 200.

```json
{ "error": "The restaurant is currently closed. New orders can only be placed during opening hours." }
```

`restaurant.isOpen` in `GET /api/customer/menu` and `dining.restaurant.isOpen` in `GET /api/customer/context` report the same state. `canOrder` only says whether the diner has an active table session.

### Opening exceptions and booking slots

`PATCH /api/restaurants/opening-exceptions` uses the active restaurant. Send the restaurant timezone and the current exception as `previous`, or null when creating one. Set `window` to `closed`, a same-day `HH:MM-HH:MM` interval or null to remove an override. Conflicting updates return 409.

```json
{ "date": "2035-06-01", "timezone": "Asia/Kolkata", "previous": null, "window": "10:00-16:00" }
```

`GET /api/staff/bookings/slots` takes `date`, `tableId`, `durationMinutes` and an optional `editId` to exclude the booking being edited. Suggestions are local start times. Booking writes recheck hours and table holds. The customer menu and context expose today's `hoursException` as the interval, `closed` or null.

### Kitchen ticket printing

Use `GET /api/kitchen/orders/[orderId]/print` for a preview. Include `stationTicketId` for routed orders. The response contains only kitchen details and a `printed` flag. The preview does not create an audit event.

Send `POST` to the same path with a fresh UUID for each deliberate request. Use null for a legacy order's station ticket and null for the first print's reason. For a reprint, choose `LOST`, `UNREADABLE` or `DAMAGED`. Retry an uncertain request with the original UUID and identical fields. A competing first print returns 409. The server checks access again before returning the ticket.

### Kitchen queue and floor overview

`GET /api/kitchen/orders?view=active` reads up to 100 orders by creation time, oldest first. History reads up to 60 by update time, newest first. Both break ties by ascending order ID.

Pass `nextCursor` as the URL-encoded `cursor` on the next request with the same view and filters. Stop at `null`. A page can have no tickets after station permissions and filters apply. The board skips empty pages, starts over when filters change and rebuilds loaded pages on refresh so new or moved orders can appear. A malformed cursor or a cursor from the other view returns 400.

An empty queue can look like

```json
{ "tickets": [], "nextCursor": null, "stockAlerts": [], "overdueThresholdMinutes": 15 }
```

`GET /api/staff/floor` returns tables, orders and alerts. An empty overview can look like

```json
{ "tables": [], "orders": [], "alerts": [] }
```

### Admin orders

`GET /api/admin/orders?page=1&pageSize=25` returns a page of orders and the total count.

```json
{ "orders": [], "total": 0, "page": 1, "pageSize": 25 }
```

### Errors

For example, an invalid order body can return 400 with a message:

```json
{ "error": "Cart cannot be empty" }
```

A missing dining session on order creation returns 401. A missing resource can return 404, while an invalid order-state transition may return 409. Error messages can vary by validation failure.

### Game moves

The move body depends on the game. Tic-tac-toe uses `cell`, connect four uses `column`, rock-paper-scissors uses `choice` with `ROCK`, `PAPER` or `SCISSORS`, and trivia uses `questionId` and `optionIndex`. The game service validates the move against the current game state.

The table join body may contain `displayName` (1–60 characters). An empty body is also accepted.

