-- Runs once, when the Postgres container starts with an empty data volume (docker-entrypoint-initdb.d).
-- The dev database (POSTGRES_DB) is created by the image itself; this adds the database the integration tests use.
-- To run it again, reset the volume: npm run db:reset && npm run db:up
-- Runs as POSTGRES_USER, so that user owns it. Keep POSTGRES_DB different from school_os_test.
CREATE DATABASE school_os_test;
