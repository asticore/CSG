-- Super admins: administrators with the owner's powers (every page, page permissions, Field Library, "Sign in as").
-- Only the owner or another super admin can grant it; nobody but the owner can change the owner's own login.
ALTER TABLE "user" ADD COLUMN "superAdmin" INTEGER NOT NULL DEFAULT 0;
