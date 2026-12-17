# Browser end-to-end test

Runs the full order journey in Chromium: guest orders, counter records cash payment,
kitchen cooks, collection verifies and confirms, the same token is rejected a second time.

Requires the API (`backend`: `npm run dev`), the frontend (`frontend`: `npm run dev`) and seeded data (`npm run seed`).

```bash
pip install playwright && playwright install chromium
python3 e2e/order_journey.py
```

## Layout check
`BASE_URL=http://127.0.0.1:4000 python3 e2e/layout_check.py` prints page width for admin and counter screens at phone and tablet sizes, and saves screenshots to /tmp.
