-- Two-step sign-in (Better Auth two-factor plugin): authenticator-app codes (TOTP) with one-time backup codes.
-- The secret and the backup codes are stored encrypted (keyed by BETTER_AUTH_SECRET); nothing here is readable on its own.
ALTER TABLE "user" ADD COLUMN "twoFactorEnabled" INTEGER NOT NULL DEFAULT 0;
-- Set by an administrator: this login must use two-step sign-in. (Owner and super admins are always required.)
ALTER TABLE "user" ADD COLUMN "mfaRequired" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "twoFactor" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "secret" TEXT NOT NULL,
  "backupCodes" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "verified" INTEGER NOT NULL DEFAULT 1,
  "failedVerificationCount" INTEGER NOT NULL DEFAULT 0,
  "lockedUntil" TEXT
);
CREATE INDEX "twoFactor_userId_idx" ON "twoFactor" ("userId");
CREATE INDEX "twoFactor_secret_idx" ON "twoFactor" ("secret");
