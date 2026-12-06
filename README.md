# 🥬 Daily Fresh – online vegetable store

One project = customer website + admin dashboard. **No npm packages, no paid software.**

## Features
**Customer** (`/`): mobile-number OTP login · browse/search/filter vegetables, fruits, chicken & mutton (sold by 250 g steps) · cart · address book (add/edit/delete/default) · delivery-slot picker · checkout with **UPI** (QR code) or **cash on delivery** · order history, order tracking, cancel before confirmation.

**Admin** (`/admin`): dashboard (orders today, revenue, outstanding payments, low stock) · manage order status · verify/mark payments · add/edit products & stock · customer list.

**Hyperlocal:** set `SERVICE_PINCODES` / `SERVICE_AREA_NAME` in `.env` – addresses outside your area are rejected.
**Mobile / app:** fully responsive with a bottom tab bar on phones, and installable as a PWA ("Add to Home Screen") – the first step toward a store app.

## Free software needed
Only **Node.js 22.13 or newer** (free): https://nodejs.org  (SQLite is built into Node, so no database install).

## Run locally
```bash
cp .env.example .env     # edit values
npm start
```
Open http://localhost:3000 (shop) and http://localhost:3000/admin.
Admin = any mobile listed in `ADMIN_MOBILES` (default `9999999999`).
With `DEV_OTP=true` the OTP is shown on screen (no SMS needed for testing).

## Deploy for free (upload the project)
Push this folder to a GitHub repo, then use any of:
- **Render.com** (free web service): New → Web Service → connect repo → Build: *(empty)* · Start: `npm start`. Add the env vars from `.env.example`.
- **Railway / Fly.io / Koyeb**: same idea (they have free trials/tiers).
- Any VPS: `npm start` behind nginx.

> ⚠️ Data lives in `data/shop.db` (SQLite file). Free hosts often wipe disk on redeploy/sleep. Attach a persistent disk (set `DB_FILE=/disk/shop.db`) or move to a hosted free DB (Supabase/Neon) before real customers.

## Before going live (important)
1. Set a long random `SECRET`.
2. Set `DEV_OTP=false` and configure SMS. Twilio trial works out of the box (`TWILIO_*` vars). For Indian production SMS use MSG91 / Fast2SMS (DLT registration required) – edit `sendSms()` in `server.js`.
3. Set your real `ADMIN_MOBILES` and `UPI_ID`.
4. Serve over HTTPS (Render etc. do this automatically).

## Payments
- **UPI**: customer scans the QR code (or taps *Pay with UPI app*) and presses *I have paid*; admin checks the bank app and clicks **Mark paid** (Payments tab).
- Want automatic online payments (cards/UPI intent)? Add **Razorpay** (free test mode, ~2% fee live): create an order server-side in `POST /api/orders`, verify the signature webhook, and set `payment_status='paid'`.

## Structure
```
server.js   API + static server (OTP auth, addresses, orders, admin)
db.js       SQLite schema + sample products
public/     index.html/app.js (shop) · admin.html/admin.js · common.js · style.css
```
