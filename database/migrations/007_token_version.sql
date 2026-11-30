-- Sessions end when the password changes: each login token carries the user's token_version, which is
-- increased on password change, password reset and when an admin disables the account. Run once on
-- databases created before this change (the backend refuses to start without it):
--   docker compose exec -T db sh -c 'mysql -u"$MYSQL_USER" -p"$MYSQL_PASSWORD" "$MYSQL_DATABASE"' < database/migrations/007_token_version.sql
-- Existing login tokens stop working once the new backend runs; users simply log in again.
ALTER TABLE users ADD COLUMN token_version INT NOT NULL DEFAULT 0 AFTER language;
