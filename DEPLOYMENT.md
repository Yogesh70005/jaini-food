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

The repository includes a Workers entry point, static asset binding, R2 photo storage, and a MySQL Hyperdrive binding. Cloudflare requires a Cloudflare account and an existing MySQL database reachable by Hyperdrive; the MySQL server at `127.0.0.1` on a developer PC is for local testing only. Do not expose a local MySQL port to the public internet.

### Test locally

1. Copy `.dev.vars.example` to `.dev.vars`.
2. Set the local MySQL connection URL, owner credentials, and Firebase web configuration in `.dev.vars`. Local Firebase token verification does not require the Admin service-account key; revocation checks are disabled during local development. Keep this file private; it is ignored by Git.
3. Initialize the local MySQL schema and starter data, then run the Worker locally:

```text
npm run db:init:worker
npm run dev:worker
```

### Deploy

1. Create a production MySQL database with your database provider. In Cloudflare, create a Hyperdrive configuration pointing to that database. Use the provider's recommended TLS and network access settings.
2. Replace the placeholder Hyperdrive ID in `wrangler.jsonc` with the ID from Cloudflare.
3. Create the R2 bucket named `jaini-food-uploads` (or update the name in `wrangler.jsonc`).
4. Put the schema and starter data in the production MySQL database by temporarily setting `MYSQL_URL` in `.dev.vars` to the production database URL and running `npm run db:init:worker`. Restore the local URL afterward. The initializer creates missing tables and does not delete existing records.
5. In Firebase Console, enable Google under **Authentication → Sign-in method**, and add the deployed `workers.dev` hostname (and any custom hostname) to **Authentication → Settings → Authorized domains**. Create a Firebase Admin service-account key for the same project; production token revocation checks require it.
6. Log in using `npx wrangler login`. Configure Worker variables/secrets in the Cloudflare dashboard (or with `npx wrangler secret put`): `APP_ORIGIN`, `SESSION_SECRET`, `OWNER_EMAIL`, `OWNER_PASSWORD`, all six `FIREBASE_*` web config values, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY`. Add SMTP variables if email verification and password reset are needed. Never commit service-account credentials or paste them into chat.
7. Deploy:

```text
npm run deploy:worker
```

Cloudflare Workers runs the Express server with Node.js compatibility, while Hyperdrive connects to the managed MySQL database. Uploaded images persist in R2. The Worker skips schema creation at runtime; run the initializer before deployment. Cloudflare account login, the Hyperdrive ID, the production MySQL URL, Firebase service-account credentials, and deployment authorization must be supplied by an account owner.

References: [Express on Workers](https://developers.cloudflare.com/workers/tutorials/deploy-an-express-app/), [Hyperdrive](https://developers.cloudflare.com/hyperdrive/), and [R2](https://developers.cloudflare.com/r2/).
