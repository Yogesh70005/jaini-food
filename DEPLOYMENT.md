# Deploy Jaini Food to Render

The free URL `https://jaini-food.onrender.com` is not live until a Render web service is deployed.

## Requirements

- A GitHub repository containing this project
- A Render account
- A local PostgreSQL migration or a fresh database

## Deploy

1. Push this project to GitHub.
2. In Render, choose **New > Blueprint**.
3. Connect the GitHub repository.
4. Render reads `render.yaml`.
5. Enter the required owner email, owner password and owner invite code.
6. Deploy the web service and PostgreSQL database.

The Blueprint sets:

- `https://jaini-food.onrender.com`
- A free Render web service
- A free Render PostgreSQL database
- Secure production session cookies
- PostgreSQL SSL for the hosted database

The free Render PostgreSQL database expires after 30 days. Back up the database before expiration.
