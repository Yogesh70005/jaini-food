# Jaini Food

A mobile-first, responsive cafe website for Jaini Food in Nimbahera. The project uses semantic HTML5, CSS3, vanilla JavaScript, Express and PostgreSQL.

## Pages

- `/` — homepage
- `/menu` — category filtering, search, dish details and reviews
- `/about` — cafe story
- `/gallery` — editorial gallery with lightbox
- `/reservation` — reservation form that saves a request and opens WhatsApp
- `/account` — separate customer account system
- `/login` — customer/admin login chooser
- `/cart` — persistent cart
- `/checkout` — demo checkout with server-calculated totals
- `/admin` — separate owner system

## Run locally

1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env`.
3. Set `SESSION_SECRET`, `OWNER_EMAIL`, `OWNER_PASSWORD`, `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, OAuth client credentials and SMTP settings.
4. Run:

```text
npm install
npm start
```

Open `http://localhost:3000`.

For local Windows PostgreSQL, `PGHOST=localhost`, `PGPORT=5432`, and SSL is disabled automatically by the application.

## PostgreSQL migration

Existing SQLite application data can be copied into PostgreSQL without deleting records:

```text
npm run migrate
```

The migration reads `data/brew-bite.sqlite` by default. Set `SQLITE_PATH` to use another source file.

Test the PostgreSQL connection:

```text
npm run db:test
```

## Owner access

The owner account is created from `OWNER_EMAIL` and `OWNER_PASSWORD`. It can sign in from `/admin` on any device because sessions are stored in PostgreSQL. The owner can:

- Add, edit and delete dishes
- Upload validated dish photos
- Edit cafe name, tagline, hero content, address, phone, WhatsApp number and opening hours
- Edit delivery fee and tax percentage
- Update order statuses
- Confirm or cancel reservation requests

Additional admin accounts can be created from `/admin?mode=register`. Customer and admin login pages also include Google and GitHub OAuth buttons.

Password reset emails require `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` and `MAIL_FROM`.

Customer registration always creates a `customer` role. Privileged roles cannot be assigned by a customer.

## API

- `GET /api/settings`
- `GET /api/dishes`
- `GET /api/dishes/:id/reviews`
- `POST /api/dishes/:id/reviews`
- `POST /api/reservations`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`
- `GET /api/auth/me`
- `POST /api/orders`
- `GET /api/orders/my`
- `POST /api/admin/dishes`
- `PUT /api/admin/dishes/:id`
- `DELETE /api/admin/dishes/:id`
- `POST /api/admin/dishes/:id/photo`
- `GET /api/admin/settings`
- `PUT /api/admin/settings`
- `GET /api/admin/orders`
- `PUT /api/admin/orders/:id/status`
- `GET /api/admin/reservations`
- `PUT /api/admin/reservations/:id/status`

State-changing requests require the session CSRF token from `GET /api/csrf-token`.

## Tests

```text
npm test
npm audit --omit=dev
```

Tests cover owner authorization, dish management, customer reviews, server-calculated checkout, negative quantity rejection, settings updates and reservation requests.

## Production

The checkout is intentionally a demo. A live payment gateway requires server-side payment-provider integration and signed webhook verification. Deploy behind HTTPS and use a long production `SESSION_SECRET`.
