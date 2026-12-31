# alokworld.in — Architecture & Project Guide

Technical architecture and codebase reference for **alokworld.in** (Akhil Bharatiya Lodhi-Lodha Adhikari-Karmachari Sangh / Samaj Community Directory), built on Next.js App Router, MongoDB, Cloudinary, and Resend.

## System Overview

The application serves both a public community portal (directory, events, gallery, personalities, CMS pages, and contact secretariat) and a protected admin console (`/admin`) from a single Next.js full-stack codebase.

```text
Browser / Client
   ├── Public Pages (/ , /directory, /events, ...) ──▶ /api/* ──▶ MongoDB (Atlas + fallback)
   └── Admin Console (/admin/*)
          └── src/proxy.js (cookie check) ──▶ /api/admin/* & /api/*
                                                 ├── Cloudinary (media uploads)
                                                 └── Resend (outbound + webhooks)
```

## Tech Stack

| Layer | Technology | Version / Notes |
| :--- | :--- | :--- |
| Framework | Next.js (App Router) | `16.4.2` (`cacheComponents`, `partialPrefetching`) |
| UI Runtime | React & React DOM | `19.3.0` |
| Styling & Motion | Tailwind CSS v4, Framer Motion, Swiper | `@tailwindcss/turbopack`, `framer-motion` `14.5.0`, `swiper` `14.3.0` |
| Rich Text & Sanitization | Tiptap, `marked`, `sanitize-html` | `@tiptap/react` `3.32.0`, `sanitize-html` `2.18.1` |
| Database & ODM | MongoDB + Mongoose | `mongoose` `9.11.2` |
| Authentication | JWT + bcryptjs | `jsonwebtoken` `9.0.3`, `bcryptjs` `3.0.3` |
| Media Storage | Cloudinary SDK | `cloudinary` `2.11.0` (server-only) |
| Email Delivery | Resend SDK | `resend` `6.34.1` |

## Project Structure

| Path | Responsibility |
| :--- | :--- |
| [src/app/](src/app/) | App Router pages, metadata/SEO (`layout.js`, `robots.js`, `sitemap.js`), and REST API route handlers |
| [src/components/](src/components/) | Reusable UI, carousels, sidebars, rich-text editor, and [admin/](src/components/admin/) modals |
| [src/lib/](src/lib/) | Server utilities for DB connection, auth, Cloudinary, Resend email, CMS, audit logging, rate limiting, and rich text |
| [src/models/](src/models/) | Mongoose schemas for MongoDB collections |
| [src/data/](src/data/) | Static seed/source datasets (`members.js`, `alok_master_data.json`) |
| [src/translations/](src/translations/) | UI copy modules (`public-hi.js`, `admin-en.js`) |
| [src/proxy.js](src/proxy.js) | Request proxy guarding `/admin/:path*` routes (redirects unauthenticated requests to `/admin/login`) |
| [scripts/](scripts/) | CLI data-import, Cloudinary upload/mapping, Atlas sync, security/audit checks, and [backups/](scripts/backups/) |
| [public/](public/) | Static SVGs, site mindmap PDF, and [public/asset/data/](public/asset/data/) reference files |

## Application Routes

### Public & Admin Pages

| Route | Source File | Purpose |
| :--- | :--- | :--- |
| `/` | [src/app/page.js](src/app/page.js) | Home portal (hero, announcements, featured carousel, directory table, events, video) |
| `/directory` | [src/app/directory/page.js](src/app/directory/page.js) | Searchable & filterable member directory |
| `/member/[id]` & `/members/[slug]` | [src/app/member/[id]/page.js](src/app/member/%5Bid%5D/page.js) | Individual member profile views |
| `/events`, `/gallery`, `/personalities` | [src/app/events/page.js](src/app/events/page.js) | Events schedule, photo gallery, and prominent personalities |
| `/about`, `/history`, `/organization`, `/aloksangh` | [src/app/about/page.js](src/app/about/page.js) | Organization background, history, and Sangh information (`/mahasabha` redirects to `/aloksangh`) |
| `/contact`, `/privacy`, `/terms` | [src/app/contact/page.js](src/app/contact/page.js) | Secretariat contact form and legal pages |
| `/admin`, `/admin/[tab]`, `/admin/login` | [src/app/admin/page.js](src/app/admin/page.js) | Admin dashboard tabs and cookie-based login |

### API Endpoints

| Domain | Endpoints | Key Files |
| :--- | :--- | :--- |
| Auth & Admin Users | `/api/auth`, `/api/admin/users`, `/api/admin/stats`, `/api/admin/sitemap`, `/api/audit-logs` | [src/app/api/auth/route.js](src/app/api/auth/route.js) |
| Directory & CMS | `/api/members`, `/api/members/[id]`, `/api/pages`, `/api/pages/[slug]`, `/api/personalities` | [src/app/api/members/route.js](src/app/api/members/route.js) |
| Site Features | `/api/events`, `/api/gallery`, `/api/gallery/[id]`, `/api/settings`, `/api/contact` | [src/app/api/events/route.js](src/app/api/events/route.js) |
| Media Upload | `/api/upload` | [src/app/api/upload/route.js](src/app/api/upload/route.js) |
| Email & Webhooks | `/api/admin/emails/*` (`compose`, `notify`, `reply`, `retry`), `/api/webhooks/inbound-email`, `/api/webhooks/resend` | [src/app/api/webhooks/resend/route.js](src/app/api/webhooks/resend/route.js) |

## Data Layer & Models

Database connectivity is managed by `connectDB()` in [src/lib/db.js](src/lib/db.js):

- **Connection Caching:** Reuses `global.mongoose` across hot reloads and serverless invocations; resets cache on disconnect or error.
- **Primary & Fallback Routing:** Prefers `MONGODB_URI` (or `MONGODB_ATLAS_URI` in production when a local URI is set) and falls back to `MONGODB_FALLBACK_URI` if primary connection fails.
- **Bootstrap Seeding:** `seedInitialDataIfEmpty()` seeds verified records into `Member`, default `SiteSettings`, and an initial `superadmin` `Admin` account when collections are empty.

| Model | File | Purpose |
| :--- | :--- | :--- |
| `Member` | [src/models/Member.js](src/models/Member.js) | Member profiles, designations, privacy/publish flags, featured ordering |
| `Admin` | [src/models/Admin.js](src/models/Admin.js) | Admin users, bcrypt password hashes, and roles |
| `SiteSettings` | [src/models/SiteSettings.js](src/models/SiteSettings.js) | Global site branding, hero/ad banners, SEO fields, maintenance state, events config |
| `PageContent` | [src/models/PageContent.js](src/models/PageContent.js) | CMS-managed page content loaded via `getPageContent(slug)` in [src/lib/cms.js](src/lib/cms.js) |
| `Personality` | [src/models/Personality.js](src/models/Personality.js) | Prominent community personalities |
| `GalleryItem` | [src/models/GalleryItem.js](src/models/GalleryItem.js) | Gallery media items |
| `Contact` | [src/models/Contact.js](src/models/Contact.js) | Public contact form inquiries |
| `EmailLog` | [src/models/EmailLog.js](src/models/EmailLog.js) | Outbound/inbound Resend email audit trail |
| `AuditLog` | [src/models/AuditLog.js](src/models/AuditLog.js) | Admin mutation and security audit records |

## Auth, Media & Email Integrations

### Authentication & Protection

- **Proxy Gate:** [src/proxy.js](src/proxy.js) intercepts `/admin/:path*` (excluding `/admin/login`) and redirects to `/admin/login` when the `admin_token` cookie is absent.
- **Token Verification:** [src/lib/auth.js](src/lib/auth.js) signs 7-day JWTs (`signAdminToken`) and extracts tokens from `admin_token` cookies, `Authorization: Bearer <token>`, or `x-admin-token` headers (`getAdminTokenFromRequest`).
- **Brute-Force Guard & Sanitization:** `/api/auth` applies IP rate limiting (`10` attempts per `15` minutes via [src/lib/rate-limit.js](src/lib/rate-limit.js)), and `sanitizeContent()` strips unsafe HTML via [src/lib/richText.js](src/lib/richText.js).

### Media Uploads (Cloudinary)

- [src/lib/cloudinary.js](src/lib/cloudinary.js) is marked `server-only` so credentials never bundle into client code.
- Supports `CLOUDINARY_URL` or individual `CLOUDINARY_CLOUD_NAME` / `CLOUDINARY_API_KEY` / `CLOUDINARY_API_SECRET` variables and uploads buffers via `uploadImageBuffer()`.
- Remote images from `res.cloudinary.com` and `images.unsplash.com` are permitted in [next.config.mjs](next.config.mjs).

### Transactional Email (Resend)

- `sendTransactionalEmail()` in [src/lib/email.js](src/lib/email.js) creates a `processing` record in `EmailLog` before sending through Resend.
- Uses `RESEND_FROM_EMAIL` as primary sender with an automatic domain-validation fallback to `onboarding@resend.dev`, and logs simulation mode when `RESEND_API_KEY` is unset.

## Environment & Scripts

### Environment Variables

Define secrets in `.env` / `.env.local` (see [.env.example](.env.example); never commit real values):

| Variable | Category | Purpose |
| :--- | :--- | :--- |
| `MONGODB_URI`, `MONGODB_ATLAS_URI`, `MONGODB_FALLBACK_URI` | Database | Primary, Atlas, and fallback MongoDB connection strings |
| `JWT_SECRET` | Auth | Secret key for signing and verifying admin JWTs |
| `INITIAL_ADMIN_EMAIL`, `INITIAL_ADMIN_PASSWORD` | Auth | Seed credentials when `Admin` collection is empty |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Media | Server-side Cloudinary upload/delete credentials (`CLOUDINARY_URL` also supported) |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CONTACT_NOTIFICATION_EMAIL` | Email | Resend API key, verified sender address, and inquiry alert inbox |
| `NEXT_PUBLIC_SITE_URL` | Public / SEO | Canonical site base URL used in `metadataBase` |

### NPM & Maintenance Scripts

Defined in [package.json](package.json):

| Command | Action |
| :--- | :--- |
| `npm run dev` | Start Next.js development server |
| `npm run build` | Build production application |
| `npm run start` | Serve production build |
| `npm run lint` | Run ESLint across the repository |

Additional operational utilities reside in [scripts/](scripts/) (`seed.js`, `sync-local-to-atlas.mjs`, `upload-all-to-cloudinary.mjs`, `apply-cloudinary-urls.mjs`, `production-audit-test.mjs`, `test-admin-security.mjs`).

## Security Headers & Next Config

Configured in [next.config.mjs](next.config.mjs):

| Setting | Value / Behavior |
| :--- | :--- |
| `redirects()` | `/mahasabha` → `/aloksangh` (`permanent: false`) |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `SAMEORIGIN` |
| `X-XSS-Protection` | `1; mode=block` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` |

## Operational Checklist

- [ ] Replace any `<placeholder>` values for `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` in `.env` before seeding.
- [ ] Verify `RESEND_FROM_EMAIL` and `CONTACT_NOTIFICATION_EMAIL` spelling and domain verification in Resend.
- [ ] Fix missing `=` on `RESEND_API_KEY` in [.env.example](.env.example).
- [ ] Run `npm run lint` and `npm run build` after configuration updates to verify compilation.
