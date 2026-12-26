# Development and Verification Record

## Project: Lead Desk – Bug Fixes

This document records the implementation work and verification performed for the Lead Desk assignment. It summarizes the engineering tasks, debugging decisions, and test results.

## 1. Project Investigation

Reviewed the existing React frontend, Node.js/Express API, SQLite database, migration structure, and test suite. The existing architecture was retained while investigating the six reported issues.

## 2. Issues Addressed

1. **Daily digest date boundary:** Updated the reporting window to use explicit Indian Standard Time (IST) boundaries so late-night leads are included correctly in the previous day's digest.
2. **Leads today counter:** Replaced instance-local counting with a database-backed count using the IST reporting window.
3. **Leads list performance:** Reworked the listing query to retrieve lead information and aggregated note counts without executing separate queries for every lead. Added supporting database indexes.
4. **Team-level access:** Applied team-based authorization to lead listing, individual lead access, and note creation while retaining administrator access.
5. **Legacy notes migration:** Added a forward-only migration to preserve and expose notes from the legacy database structure.
6. **Duplicate submissions:** Added transactional idempotency and outbox handling to ensure repeated submissions do not create duplicate leads or thank-you messages.

## 3. Reliability and Data Integrity

The lead creation, idempotency record, and email outbox entry are handled within a database transaction. A failure during outbox creation rolls back the transaction, allowing a safe retry.

The existing application structure and historical lead records were preserved.

## 4. Testing and Verification

The following checks were completed:

- Full automated test suite: **11 passed, 0 failed**.
- UTC timezone test run: **11 passed, 0 failed**.
- Production frontend build: **passed**.
- API health and seeded-data checks: passed.
- Team-level access checks: passed.
- Duplicate submission and transaction rollback/retry checks: passed.
- Local enquiry form smoke test: one thank-you message displayed after submission.

The production build reports an existing Vite notice that the configured output directory is outside the project root.

## 5. Runtime Compatibility

Verification was performed using Node.js v26.13.1. Node.js 22 was not available in the verification environment, so direct execution on Node.js 22 has not been confirmed.

## 6. Implementation Notes

The project uses the existing `x-user-id` mechanism for identifying demo users. This is suitable for the assignment's demonstration environment but is not a substitute for production-grade authentication. A production deployment should use verified authentication and trusted server-side identity.
