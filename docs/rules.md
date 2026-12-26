# Shop rules

**Products**

| sku | name | price | stock |
|---|---|---|---|
| lamp | Desk lamp | 40.00 | 5 |
| shade | Glass shade | 19.99 | 8 |
| bulb | Warm bulb | 5.00 | 50 |

**Placing an order**

- An order has one or more items. The quantity of each item is a whole number from 1 to 10.
- An order for more than what is in stock is refused with 409, and nothing is taken from stock.
- Any other invalid order is refused with 400.
- Placing an order takes the items out of stock.
- When two customers order the last item at the same moment, only one of them gets it.
- One press of "Place order" makes one order, even when the button is double-clicked.

**Price**

- The coupon `WELCOME10` takes 10% off the items. An unknown coupon is refused with 400.
- Shipping costs 5.00. It is free when the items cost 50.00 or more after the discount. Shipping itself is never discounted.
- Amounts are in cents in the API and rounded to the nearest cent.

**After the order**

- The confirmation shows the order number, the total and the day the order was placed. The shop is in Istanbul, so the day is the day in Istanbul, wherever the customer is. The saved order has the status `received`.
- An order moves from `received` to `packed`.
- An order can be cancelled while it is `received`. Cancelling puts the items back in stock. Cancelling at any other status is refused with 409.
- Customers only see and cancel their own orders. For anyone else the order does not exist: 404. The shop recognises a customer by a cookie it sets on the first request.
- When something is refused, the customer sees why.

# API

| request | body | answer |
|---|---|---|
| `GET /api/products` | | 200 `[{ sku, name, price, stock }]` |
| `POST /api/orders` | `{ items: [{ sku, qty }], coupon? }` | 201 `{ id, status, placedAt, items, subtotal, discount, shipping, total }` |
| `GET /api/orders` | | 200, a list of the customer’s orders |
| `GET /api/orders/:id` | | 200, one order, or 404 |
| `POST /api/orders/:id/pack` | | 200, the order. The warehouse calls this, so it works for every order |
| `POST /api/orders/:id/cancel` | | 200, the order |

Errors look like `{ error: "a sentence" }`.

# Page

The page at `/` has one number field per product, labelled with the product name, a `Coupon` field and a `Place order` button. After an order, a region named `Order` shows the heading `Order 1048 received`, a line `Total 45.00`, a line `Placed on 5 March` and a `Cancel order` button. After cancelling, the heading is `Order 1048 cancelled`. Errors appear in an element with the role `alert`.
