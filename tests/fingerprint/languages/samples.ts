/*
 * Each entry is one cause to fix, with every way to trigger it. This is the right answer for grouping.
 * Every app here has the same API and the same causes, so the languages can be compared.
 */

import type { Random } from '../samples'

type Call = { method: 'GET' | 'POST'; path: string; body?: unknown }

const get = (path: string): Call => ({ method: 'GET', path })
const post = (path: string, body: unknown = {}): Call => ({ method: 'POST', path, body })

const ROOMS = ['deluxe', 'suite', 'family']

const order = (r: Random, extra: object = {}) => ({
  sku: 'MUG',
  quantity: 1,
  price: r.int(50, 900),
  coupon: '',
  ...extra,
})

export const SAMPLES: Record<string, ((r: Random) => Call)[]> = {
  'coupon-missing': [
    (r) => post('/orders', order(r, { coupon: r.letters(6).toUpperCase() })),
    (r) => post('/cart/preview', order(r, { coupon: r.letters(6).toUpperCase() })),
  ],
  'installment-index': [(r) => post('/installments', { months: r.pick([24, 30, 36, 48]) })],
  'order-not-found': [(r) => get(`/orders/${r.id('ord')}`), (r) => post(`/orders/${r.id('ord')}/cancel`)],
  'out-of-stock': [
    (r) =>
      post(
        '/orders',
        order(r, {
          sku: r.pick(['TS-RED-XL', 'MUG-01', 'cap_blue', 'Cotton Shirt']),
          quantity: r.int(11, 40),
        }),
      ),
  ],
  'email-taken': [() => post('/users', { email: 'taken@example.com' })],
  'user-id-not-uuid': [
    (r) => get(`/users/${r.pick(['me', r.letters(5), String(r.int(1, 999)), 'undefined'])}`),
  ],
  'coupon-table-missing': [(r) => get(`/users/${r.uuid()}/coupons`)],
  'settings-not-json': [
    (r) =>
      post('/settings', {
        raw: r.pick(['oops', '<html><body>502</body></html>', `theme=${r.letters(4)}`, '{"a":']),
      }),
  ],
  'tracking-upstream': [(r) => get(`/orders/${r.id('ord')}/tracking?status=${r.pick([500, 502, 503])}`)],
  'stock-upstream': [(r) => get(`/stock?status=${r.pick([500, 502, 503])}`)],
  'recommendation-unreachable': [() => get('/recommendations'), () => get('/home')],
  'image-missing': [(r) => get(`/images/${r.letters(8)}-${r.int(1, 99)}.png`)],
  'page-not-number': [(r) => get(`/accounts/${r.letters(3)}/page`)],
  'category-loop': [(r) => get(`/breadcrumb/${r.letters(5)}`)],
  'wishlist-without-session': [() => get('/me/wishlist')],
  'reviews-without-session': [() => get('/me/reviews')],
  'partner-slow': [() => get('/slow')],
  'insufficient-funds': [
    (r) => post('/transfers', { balance: r.int(1, 99), amount: r.int(100, 9999) }),
    (r) => post('/transfers/schedule', { balance: r.int(1, 99), amount: r.int(100, 9999) }),
  ],
  'currency-unsupported': [(r) => get(`/fee/${r.pick(['XBT', 'USD', 'JPY'])}`)],
  'rate-missing': [(r) => get(`/quote/${r.pick(ROOMS)}`), (r) => get(`/compare/${r.pick(ROOMS)}`)],
  'move-without-room': [(r) => post('/move', { guestId: r.id('gst') })],
  'move-without-guest': [(r) => post('/move', { roomId: r.id('room') })],
  'daily-limit': [(r) => get(`/limit/${encodeURIComponent(`+668${r.int(10_000_000, 99_999_999)}`)}`)],
  'ship-wrong-state': [
    (r) => post(`/orders/${r.id('ord')}/ship`, { state: r.pick(['cancelled', 'delivered', 'refunded']) }),
  ],
  'profile-unreadable': [(r) => get(`/profile/${r.uuid()}`)],
  'invoice-without-row': [(r) => get(`/invoices/${r.uuid()}`)],
  'customer-without-row': [(r) => get(`/customers/${r.uuid()}`)],
  'csv-not-built': [() => get('/export/csv')],
  'pdf-not-built': [() => get('/export/pdf')],
  'average-of-nothing': [() => get('/average')],
  'deposit-too-large': [(r) => post('/deposit', { amount: r.int(3, 9) * 1_000_000_000 })],
  'notify-gave-up': [(r) => get(`/notify/${r.int(1, 999)}`)],
  'receipt-wrong-type': [(r) => get(`/receipt/${r.int(1, 999)}`)],
  'time-zone-unknown': [
    (r) => get(`/time?zone=${encodeURIComponent(r.pick(['Asia/Bangkokk', 'Bangkok', 'GMT+7:00x']))}`),
  ],
  'expiry-invalid': [(r) => get(`/expiry/${r.pick(['tomorrow', '2026-13-40', '32-12-2026'])}`)],
}
