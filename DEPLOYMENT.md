# Deploy Jaini Food to Render

The free URL `https://jaini-food.onrender.com` is not live until a Render web service is deployed.

## Requirements

- A GitHub repository containing this project
- A Render account
- A fresh PostgreSQL database for the Render Blueprint

## Deploy

1. Push this project to GitHub.
2. In Render, choose **New > Blueprint**.
3. Connect the GitHub repository.
4. Render reads `render.yaml`.
5. Enter the required owner email, owner password and owner invite code.
6. Deploy the web service and PostgreSQL database.

The Blueprint provisions PostgreSQL and explicitly selects it for the hosted service. Local development can use MySQL by setting `DB_DIALECT=mysql` and the `MYSQL*` connection variables in `.env`.

The Blueprint sets:

- `https://jaini-food.onrender.com`
- A free Render web service
- A free Render PostgreSQL database
- Secure production session cookies
- PostgreSQL SSL for the hosted database

The free Render PostgreSQL database expires after 30 days. Back up the database before expiration.

## Cloudflare Workers

The repository includes a Workers entry point, static asset binding, and a D1 database binding. D1 is Cloudflare's SQLite-compatible managed database, so no external MySQL server or public database port is required. R2 photo storage is optional; without an R2 bucket, dish-image uploads return a clear service-unavailable response.

### Test locally

1. Copy `.dev.vars.example` to `.dev.vars`.
2. Set owner credentials and Firebase web configuration in `.dev.vars`. Local Firebase token verification does not require the Admin service-account key; revocation checks are disabled during local development. Keep this file private; it is ignored by Git.
3. Apply the local D1 schema, then run the Worker locally. The first request initializes the owner, starter menu, and settings:

```text
npm run db:init:worker
npm run dev:worker
```

### Deploy

1. Log in with `npx wrangler login`, then create the Cloudflare D1 database:

```text
npx wrangler d1 create jaini-food
```

2. Copy the returned database ID into the `database_id` field in `wrangler.jsonc`.
3. Apply the schema to the remote database:

```text
npm run db:init:worker:remote
```

4. In Firebase Console, add the deployed `workers.dev` hostname (and any custom hostname) to **Authentication → Settings → Authorized domains**. Google sign-in is managed by Firebase Authentication. Create a Firebase Admin service-account key for the same project; production token revocation checks require it.
5. Configure Worker variables/secrets in the Cloudflare dashboard (or with `npx wrangler secret put`): `APP_ORIGIN`, `SESSION_SECRET`, `OWNER_EMAIL`, `OWNER_PASSWORD`, all six `FIREBASE_*` web config values, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`. Add SMTP variables if email verification and password reset are needed. Never commit service-account credentials or paste them into chat.
6. To enable dish-photo uploads, enable R2 and bind an R2 bucket as `UPLOADS`. This is optional for the rest of the app.
7. Deploy:

```text
npm run deploy:worker
```

Cloudflare Workers runs the Express server with Node.js compatibility and D1 provides the database. Apply the schema with Wrangler migrations before deployment; Worker startup initializes the owner, starter menu, and settings. R2 is optional. Production Firebase service-account credentials and Worker secrets must be set by an account owner.

References: [Express on Workers](https://developers.cloudflare.com/workers/tutorials/deploy-an-express-app/), [D1](https://developers.cloudflare.com/d1/), and [R2](https://developers.cloudflare.com/r2/).
