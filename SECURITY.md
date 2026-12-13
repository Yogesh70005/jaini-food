# Jaini Food security implementation

The application implements the relevant controls from the supplied 30-category security audit guide.

## PostgreSQL connection

- Local host: `localhost`
- Local port: `5432`
- SSL: explicitly disabled for local development
- Credentials: loaded from environment variables
- No database URL or conflicting SSL option is used
- PostgreSQL application data is stored in the `jaini_food` database

## Implemented

- Server-side authentication and owner authorization
- Customer registration cannot assign privileged roles
- CSRF tokens for state-changing requests
- Explicit CORS origin allowlist
- Secure, HttpOnly, SameSite session cookies
- Session rotation after authentication
- bcrypt password hashing
- Zod request validation
- Parameterized SQLite queries
- SQLite constraints and foreign keys
- Server-calculated prices, tax and delivery fees
- Positive quantity validation
- Idempotency keys for orders
- Object-level session ownership
- File size, MIME and magic-byte image validation
- Isolated randomized upload storage
- Helmet security headers and restrictive CSP
- API and authentication rate limits
- Request body size limits
- Escaped dynamic frontend output
- Production-safe error responses
- Dependency audit script

## Relevant audit status

- Broken access control: implemented and tested
- IDOR/BOLA: customer identity is derived from the server session
- Exposed API keys: no secrets are committed
- Price manipulation: prices come from SQLite
- Negative quantity: server schema and database constraints
- Fake payment: demo checkout does not mark real payment success
- Privilege escalation: roles are server-controlled
- Authentication bypass: bcrypt, rate limiting and session rotation
- XSS: escaped output and CSP
- Malicious upload: signature validation and isolated storage
- SQL/NoSQL injection: parameterized SQLite statements
- JWT: not applicable; server sessions are used
- DoS: rate limits and request/upload limits
- CSRF: session CSRF token
- CORS: explicit allowlist
- Session management: secure cookie settings and invalidation
- Mass assignment: explicit Zod schemas
- Security misconfiguration: Helmet, HTTPS-ready cookies and production error handling

## Remaining production work

1. Integrate a real payment provider and verify signed webhooks.
2. Deploy behind HTTPS and set `NODE_ENV=production`.
3. Use managed secret storage and production database backups.
4. Run `npm audit`, automated tests and independent penetration testing.

The demo checkout must not be described as real payment processing.
