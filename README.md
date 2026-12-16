# Jaini Food

A mobile-first, responsive cafe website for Jaini Food in Nimbahera. The project uses semantic HTML5, CSS3, vanilla JavaScript, Express, and MySQL or PostgreSQL.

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
2. Create a MySQL database and dedicated app user, then copy `.env.example` to `.env`:

```sql
CREATE DATABASE jaini_food CHARACTER SET utf8mb4;
CREATE USER 'jaini_food_app'@'127.0.0.1' IDENTIFIED BY 'choose-a-strong-password';
GRANT ALL PRIVILEGES ON jaini_food.* TO 'jaini_food_app'@'127.0.0.1';
```

3. Set `SESSION_SECRET`, `OWNER_EMAIL`, `OWNER_PASSWORD`, `MYSQLHOST`, `MYSQLPORT`, `MYSQLDATABASE`, `MYSQLUSER`, `MYSQLPASSWORD`, OAuth client credentials and SMTP settings. Keep the database password only in `.env`.
4. Run:

```text
npm install
npm start
```

Open `http://localhost:3000`.

For local MySQL, use `MYSQLHOST=127.0.0.1`, `MYSQLPORT=3306`, `MYSQLDATABASE=jaini_food`, and `DB_DIALECT=mysql`. Set the password chosen for the dedicated MySQL account in `MYSQLPASSWORD`. For an existing PostgreSQL setup, set `DB_DIALECT=postgres` and use the `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, and `PGSSL` variables instead.

## Cloudflare Workers

The project includes a Cloudflare Workers entry point that runs the Express app, serves public files through Workers Assets, stores uploaded photos in R2, and connects to production MySQL through Hyperdrive. See [DEPLOYMENT.md](./DEPLOYMENT.md#cloudflare-workers) for account setup and deployment steps.

Local Worker testing uses `.dev.vars`; copy `.dev.vars.example` and add your local MySQL and Firebase settings. This file is ignored by Git.

## Android APK

The `android` project packages the hosted site at `https://jaini-food.onrender.com/` as a Trusted Web Activity, preserving its server-backed features and browser sign-in. Open the `android` folder in Android Studio and build an APK, or run `android\gradlew.bat assembleDebug` after installing Java 17 and Android SDK Platform 35. The debug APK is written to `android\app\build\outputs\apk\debug\app-debug.apk`.

The hosted domain needs a Digital Asset Links association with the app's signing certificate for a full-screen Trusted Web Activity. Without that association, Chrome opens the site in its secure Custom Tab fallback.

## SQLite-to-PostgreSQL migration

Existing SQLite application data can be copied into PostgreSQL without deleting records:

```text
npm run migrate
```

The migration reads `data/brew-bite.sqlite` by default. Set `SQLITE_PATH` to use another source file.
This migration script targets PostgreSQL; it does not migrate data into MySQL.

Test the selected database connection:

```text
npm run db:test
```

## Owner access

The owner account is created from `OWNER_EMAIL` and `OWNER_PASSWORD`. It can sign in from `/admin` on any device because sessions are stored in the configured SQL database. The owner can:

- Add, edit and delete dishes
- Upload validated dish photos
- Edit cafe name, tagline, hero content, address, phone, WhatsApp number and opening hours
- Edit delivery fee and tax percentage
- Update order statuses
- Confirm or cancel reservation requests

Additional admin accounts can be created from the protected **Team** section in `/admin` by a signed-in owner. Public admin registration is disabled; the initial owner is provisioned from `OWNER_EMAIL` and `OWNER_PASSWORD`. Customer and admin login pages support Firebase Google sign-in, a legacy Google OAuth fallback, and GitHub OAuth.

### OAuth and password recovery configuration

Set these variables in the Render web service's **Environment** settings, then redeploy:

- Firebase Google sign-in: create a Firebase project, register a web app, and enable **Google** under **Authentication → Sign-in method**. Add `localhost` and `jaini-food.onrender.com` to Firebase Authentication's authorized domains. Set `FIREBASE_API_KEY`, `FIREBASE_AUTH_DOMAIN`, `FIREBASE_PROJECT_ID`, `FIREBASE_STORAGE_BUCKET`, `FIREBASE_MESSAGING_SENDER_ID`, and `FIREBASE_APP_ID` from the web app configuration. Set `FIREBASE_CLIENT_EMAIL` and `FIREBASE_PRIVATE_KEY` from a service-account key for that same project in Render; keep the private key only in server environment settings. Literal `\n` sequences in `FIREBASE_PRIVATE_KEY` are converted to newlines.
- Legacy Google OAuth fallback (optional): `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set its authorized redirect URI to `https://jaini-food.onrender.com/api/auth/oauth/google/callback`.
- GitHub OAuth: `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`. Set the authorization callback URL to `https://jaini-food.onrender.com/api/auth/oauth/github/callback`.
- Gmail login verification and password-reset email: `GMAIL_USER` to the full Gmail address, `GMAIL_APP_PASSWORD` to a Google App Password (not the Gmail account password), and `MAIL_FROM` to a sender using that same Gmail address. SMTP uses `smtp.gmail.com:587` with TLS. Keep `EMAIL_OTP_REQUIRED=true` in production.

The browser uses Firebase Authentication's Google provider and sends its ID token to the server over HTTPS. The server verifies the token before creating the app's own session; Google sign-in is restricted to verified Google emails. Production verifies revocation state with Firebase Admin credentials. Local development can verify token signatures using Firebase public keys without a service-account key, but does not check revocation. Firebase's public web API key is not a service-account credential. Never put the service-account private key in browser code or commit it. The Firebase account is linked to a Jaini Food account by its verified email; owner sign-in still requires an existing owner account.

Customer registration, owner-authorized admin creation, and customer/owner password login require a 6-digit email code. Codes expire in 5 minutes, are single-use, allow at most 5 attempts, and can be resent after 60 seconds. A new customer session is not created until its registration or login code is verified; an existing owner remains signed in while verifying an added admin's email. Verified Firebase Google sign-in and GitHub sign-in do not require a second email code.

Firebase Google sign-in requires the web configuration and Google provider enabled in Firebase Authentication. Production also requires the Firebase Admin service-account credentials for revocation checking. The legacy OAuth login returns an unavailable response until its provider credentials are configured. Login verification and password reset return explicit configuration errors until Gmail credentials are present. Enable 2-Step Verification in Google Account security to create an App Password. Never commit Firebase service-account keys, OAuth secrets, or email app passwords.

Customer registration always creates a `customer` role. Privileged roles cannot be assigned by a customer.

## API

- `GET /api/settings`
- `GET /api/dishes`
- `GET /api/dishes/:id/reviews`
- `POST /api/dishes/:id/reviews`
- `POST /api/reservations`
- `POST /api/auth/register`
- `POST /api/auth/login`
- `GET /api/auth/firebase/config`
- `GET /api/auth/oauth/config`
- `POST /api/auth/firebase/google`
- `POST /api/auth/verify-email-otp`
- `POST /api/auth/resend-email-otp`
- `GET /api/auth/pending-email-otp`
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

Tests cover owner authorization, dish management, Firebase Google token verification and customer/owner role separation, customer reviews, server-calculated checkout, negative quantity rejection, settings updates and reservation requests.

## Production

The checkout is intentionally a demo. A live payment gateway requires server-side payment-provider integration and signed webhook verification. Deploy behind HTTPS and use a long production `SESSION_SECRET`.
