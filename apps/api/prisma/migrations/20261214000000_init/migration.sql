-- Giydirio (kombin) ilk migration'ı: enum'lar, tablolar, dizinler, FK'ler (Prisma'nın ürettiği
-- biçimde), sonda elle eklenen bölüm: dizi kolonlarının NOT NULL'u, CHECK kısıtları ve
-- media_usage'ın tek satırı. Kaynak: docs/kombin/schema.md (bölüm 3, 7.1, 7.3).
-- Boş veritabanına uygulanır; veri kaybı riski yoktur. Geri alma: aynı klasördeki down.sql.

-- N-4 (schema.md 7.1): Türkçe sıralama zorunlu; harmanlama yoksa migration durur, transaction geri alınır.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_collation WHERE collname = 'tr-TR-x-icu') THEN
    RAISE EXCEPTION 'kombin: "tr-TR-x-icu" harmanlamasi yok. Postgres ICU destegiyle kurulmali (postgres:16-alpine ICU icerir).';
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('USER', 'MODERATOR', 'OWNER');

-- CreateEnum
CREATE TYPE "LegalDocument" AS ENUM ('TERMS_OF_USE', 'COMMUNITY_GUIDELINES');

-- CreateEnum
CREATE TYPE "ConsentAction" AS ENUM ('GRANTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "CodePurpose" AS ENUM ('EMAIL_VERIFY', 'PASSWORD_RESET');

-- CreateEnum
CREATE TYPE "RateLimitKeyType" AS ENUM ('IP', 'INSTALL', 'ACCOUNT', 'IDENTIFIER_IP', 'TARGET_EMAIL', 'TARGET_EMAIL_IP', 'USER', 'IP_BLOCK_24', 'GLOBAL');

-- CreateEnum
CREATE TYPE "ItemCategory" AS ENUM ('TOP', 'BOTTOM', 'ONE_PIECE', 'OUTERWEAR', 'SHOES', 'ACCESSORY');

-- CreateEnum
CREATE TYPE "ItemColor" AS ENUM ('BLACK', 'WHITE', 'GRAY', 'NAVY', 'BLUE', 'RED', 'GREEN', 'YELLOW', 'BROWN', 'BEIGE', 'PINK', 'PURPLE', 'ORANGE', 'PATTERNED');

-- CreateEnum
CREATE TYPE "Season" AS ENUM ('SUMMER', 'SPRING_AUTUMN', 'WINTER');

-- CreateEnum
CREATE TYPE "Activity" AS ENUM ('CASUAL', 'WORK_SCHOOL', 'SPORT', 'EVENT', 'MEETUP', 'HOME');

-- CreateEnum
CREATE TYPE "ProcessingStatus" AS ENUM ('PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "MediaKind" AS ENUM ('ITEM_PHOTO', 'ITEM_CUTOUT', 'SHARE_PHOTO', 'SHARE_ITEM_COPY');

-- CreateEnum
CREATE TYPE "CleanupStatus" AS ENUM ('PENDING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "ItemView" AS ENUM ('CUTOUT', 'ORIGINAL');

-- CreateEnum
CREATE TYPE "OutfitVerdict" AS ENUM ('LIKE', 'DISLIKE');

-- CreateEnum
CREATE TYPE "ShareVisibility" AS ENUM ('NORMAL', 'AUTO_HIDDEN', 'SUSPENSION_HIDDEN');

-- CreateEnum
CREATE TYPE "FriendRequestStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('SHARE_LIKE', 'FRIEND_NEW_SHARE', 'FRIEND_REQUEST_ACCEPTED', 'SHARE_REMOVED');

-- CreateEnum
CREATE TYPE "CaseTargetType" AS ENUM ('SHARE', 'USER');

-- CreateEnum
CREATE TYPE "CaseStatus" AS ENUM ('OPEN', 'RESOLVED');

-- CreateEnum
CREATE TYPE "CaseOutcome" AS ENUM ('DISMISSED', 'SHARE_REMOVED', 'ACCOUNT_SUSPENDED', 'CONTENT_DELETED');

-- CreateEnum
CREATE TYPE "ReportReason" AS ENUM ('NUDITY_SEXUAL', 'HARASSMENT', 'HATE_SPEECH', 'VIOLENCE', 'SPAM', 'INAPPROPRIATE_NAME', 'INAPPROPRIATE_SHARES', 'SPAM_OR_FAKE_ACCOUNT', 'OTHER');

-- CreateEnum
CREATE TYPE "ModActionType" AS ENUM ('VIEW_CASE', 'DISMISS', 'REMOVE_SHARE', 'SUSPEND_ACCOUNT', 'UNSUSPEND_ACCOUNT', 'AUTO_HIDE');

-- CreateEnum
CREATE TYPE "ModActorType" AS ENUM ('MODERATOR', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ConflictFlag" AS ENUM ('NONE', 'ABOUT_SELF', 'OWN_REPORT');

-- CreateEnum
CREATE TYPE "BannedWordMatch" AS ENUM ('WHOLE_WORD', 'SUBSTRING');

-- CreateEnum
CREATE TYPE "ModeratorAlertKind" AS ENUM ('NEW_CASE', 'DEADLINE_20H');

-- CreateTable
CREATE TABLE "usernames" (
    "username_key" VARCHAR(20) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "account_deleted_at" TIMESTAMPTZ(3),
    "reserved_until" TIMESTAMPTZ(3),
    "reserved_by_key_hash" BYTEA,

    CONSTRAINT "usernames_pkey" PRIMARY KEY ("username_key")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(254) NOT NULL,
    "username" VARCHAR(20) NOT NULL,
    "username_key" VARCHAR(20) NOT NULL,
    "display_name" VARCHAR(40) NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'USER',
    "email_verified_at" TIMESTAMPTZ(3),
    "age_check_passed_at" TIMESTAMPTZ(3) NOT NULL,
    "suspended_at" TIMESTAMPTZ(3),
    "suspended_by_id" UUID,
    "suspended_was_moderator" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_preferences" (
    "user_id" UUID NOT NULL,
    "city_id" INTEGER,
    "last_activity" "Activity",
    "avatar_id" SMALLINT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "user_preferences_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "legal_acceptances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "document" "LegalDocument" NOT NULL,
    "version" INTEGER NOT NULL,
    "accepted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_acceptances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "location_consent_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "action" "ConsentAction" NOT NULL,
    "text_version" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "location_consent_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "verification_codes" (
    "challenge_id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "is_decoy" BOOLEAN NOT NULL DEFAULT false,
    "purpose" "CodePurpose" NOT NULL,
    "target_email_hmac" BYTEA NOT NULL,
    "code_hmac" BYTEA NOT NULL,
    "requester_ip_hmac" BYTEA NOT NULL,
    "attempt_count" SMALLINT NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "locked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "verification_codes_pkey" PRIMARY KEY ("challenge_id")
);

-- CreateTable
CREATE TABLE "code_ip_lockouts" (
    "target_email_hmac" BYTEA NOT NULL,
    "requester_ip_hmac" BYTEA NOT NULL,
    "consecutive_locked" SMALLINT NOT NULL DEFAULT 0,
    "blocked_until" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_ip_lockouts_pkey" PRIMARY KEY ("target_email_hmac","requester_ip_hmac")
);

-- CreateTable
CREATE TABLE "email_code_cap_streaks" (
    "target_email_hmac" BYTEA NOT NULL,
    "last_capped_on" DATE NOT NULL,
    "streak_days" SMALLINT NOT NULL DEFAULT 1,

    CONSTRAINT "email_code_cap_streaks_pkey" PRIMARY KEY ("target_email_hmac")
);

-- CreateTable
CREATE TABLE "code_email_blocks" (
    "target_email_hmac" BYTEA NOT NULL,
    "blocked_until" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "code_email_blocks_pkey" PRIMARY KEY ("target_email_hmac")
);

-- CreateTable
CREATE TABLE "email_block_list" (
    "email_hmac" BYTEA NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "email_block_list_pkey" PRIMARY KEY ("email_hmac")
);

-- CreateTable
CREATE TABLE "rate_limit_counters" (
    "rule" VARCHAR(48) NOT NULL,
    "key_type" "RateLimitKeyType" NOT NULL,
    "key_hash" BYTEA NOT NULL,
    "window_start" TIMESTAMPTZ(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "blocked_until" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limit_counters_pkey" PRIMARY KEY ("rule","key_type","key_hash","window_start")
);

-- CreateTable
CREATE TABLE "email_daily_usage" (
    "day" DATE NOT NULL,
    "total_count" INTEGER NOT NULL DEFAULT 0,
    "registration_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "email_daily_usage_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "wardrobe_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "owner_id" UUID NOT NULL,
    "client_upload_id" UUID NOT NULL,
    "source_hash" BYTEA,
    "status" "ProcessingStatus" NOT NULL DEFAULT 'PROCESSING',
    "open_attempts" SMALLINT NOT NULL DEFAULT 0,
    "attempt_started_at" TIMESTAMPTZ(3),
    "category" "ItemCategory",
    "colors" "ItemColor"[] DEFAULT ARRAY[]::"ItemColor"[],
    "seasons" "Season"[] DEFAULT ARRAY[]::"Season"[],
    "activities" "Activity"[] DEFAULT ARRAY[]::"Activity"[],
    "suggested_color" "ItemColor",
    "is_tagged" BOOLEAN NOT NULL DEFAULT false,
    "is_dirty" BOOLEAN NOT NULL DEFAULT false,
    "ready_at" TIMESTAMPTZ(3),
    "cleanup_status" "CleanupStatus",
    "preferred_view" "ItemView" NOT NULL DEFAULT 'CUTOUT',
    "uploader_install_hash" BYTEA,
    "cutout_open_attempts" SMALLINT NOT NULL DEFAULT 0,
    "cutout_attempt_started_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wardrobe_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_files" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "owner_id" UUID NOT NULL,
    "kind" "MediaKind" NOT NULL,
    "wardrobe_item_id" UUID,
    "cutout_item_id" UUID,
    "share_id" UUID,
    "share_item_copy_id" UUID,
    "storage_key" VARCHAR(64) NOT NULL,
    "upload_key" VARCHAR(64),
    "processed_at" TIMESTAMPTZ(3),
    "width" SMALLINT,
    "height" SMALLINT,
    "large_bytes" INTEGER NOT NULL DEFAULT 0,
    "small_bytes" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_files_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_usage" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "total_bytes" BIGINT NOT NULL DEFAULT 0,
    "share_bytes" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reconciled_at" TIMESTAMPTZ(3),

    CONSTRAINT "media_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_deletion_queue" (
    "id" BIGSERIAL NOT NULL,
    "storage_key" VARCHAR(64) NOT NULL,
    "upload_key" VARCHAR(64),
    "enqueued_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" SMALLINT NOT NULL DEFAULT 0,

    CONSTRAINT "media_deletion_queue_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outfit_feedback" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "outfit_key" BYTEA NOT NULL,
    "verdict" "OutfitVerdict" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outfit_feedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outfit_feedback_items" (
    "feedback_id" UUID NOT NULL,
    "wardrobe_item_id" UUID NOT NULL,
    "slot" "ItemCategory" NOT NULL,

    CONSTRAINT "outfit_feedback_items_pkey" PRIMARY KEY ("feedback_id","wardrobe_item_id")
);

-- CreateTable
CREATE TABLE "outfit_impressions" (
    "user_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "outfit_key" BYTEA NOT NULL,
    "shown_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outfit_impressions_pkey" PRIMARY KEY ("user_id","local_date","outfit_key")
);

-- CreateTable
CREATE TABLE "wear_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "local_date" DATE NOT NULL,
    "outfit_key" BYTEA NOT NULL,
    "activity" "Activity" NOT NULL,
    "temp_max_c" DECIMAL(4,1),
    "precipitation" BOOLEAN,
    "manual_season" "Season",
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wear_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wear_log_items" (
    "wear_log_id" UUID NOT NULL,
    "wardrobe_item_id" UUID NOT NULL,
    "slot" "ItemCategory" NOT NULL,

    CONSTRAINT "wear_log_items_pkey" PRIMARY KEY ("wear_log_id","wardrobe_item_id")
);

-- CreateTable
CREATE TABLE "shares" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "author_id" UUID NOT NULL,
    "client_request_id" UUID NOT NULL,
    "wear_log_id" UUID,
    "caption" VARCHAR(2200) NOT NULL DEFAULT '',
    "activity" "Activity" NOT NULL,
    "temp_max_c" DECIMAL(4,1),
    "precipitation" BOOLEAN,
    "manual_season" "Season",
    "status" "ProcessingStatus" NOT NULL DEFAULT 'PROCESSING',
    "open_attempts" SMALLINT NOT NULL DEFAULT 0,
    "attempt_started_at" TIMESTAMPTZ(3),
    "visibility" "ShareVisibility" NOT NULL DEFAULT 'NORMAL',
    "auto_hidden_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_item_copies" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "share_id" UUID NOT NULL,
    "wardrobe_item_id" UUID NOT NULL,
    "category" "ItemCategory" NOT NULL,
    "position" SMALLINT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_item_copies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "share_likes" (
    "share_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_likes_pkey" PRIMARY KEY ("share_id","user_id")
);

-- CreateTable
CREATE TABLE "hidden_shares" (
    "user_id" UUID NOT NULL,
    "share_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hidden_shares_pkey" PRIMARY KEY ("user_id","share_id")
);

-- CreateTable
CREATE TABLE "friend_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sender_id" UUID NOT NULL,
    "recipient_id" UUID NOT NULL,
    "status" "FriendRequestStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "friend_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friendships" (
    "user_low_id" UUID NOT NULL,
    "user_high_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friendships_pkey" PRIMARY KEY ("user_low_id","user_high_id")
);

-- CreateTable
CREATE TABLE "user_blocks" (
    "blocker_id" UUID NOT NULL,
    "blocked_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_blocks_pkey" PRIMARY KEY ("blocker_id","blocked_id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "recipient_id" UUID NOT NULL,
    "type" "NotificationType" NOT NULL,
    "share_id" UUID,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sort_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMPTZ(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderation_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "target_type" "CaseTargetType" NOT NULL,
    "share_id" UUID,
    "target_user_id" UUID,
    "target_username" VARCHAR(20) NOT NULL,
    "status" "CaseStatus" NOT NULL DEFAULT 'OPEN',
    "outcome" "CaseOutcome",
    "first_report_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auto_hidden_at" TIMESTAMPTZ(3),
    "content_deleted_at" TIMESTAMPTZ(3),
    "resolved_at" TIMESTAMPTZ(3),
    "resolved_by_id" UUID,
    "resolved_by_username" VARCHAR(20),

    CONSTRAINT "moderation_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "case_id" UUID NOT NULL,
    "target_type" "CaseTargetType" NOT NULL,
    "reporter_id" UUID,
    "reason" "ReportReason" NOT NULL,
    "description" VARCHAR(500) NOT NULL DEFAULT '',
    "friend_requests_30d" SMALLINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_shares" (
    "report_id" UUID NOT NULL,
    "share_id" UUID NOT NULL,

    CONSTRAINT "report_shares_pkey" PRIMARY KEY ("report_id","share_id")
);

-- CreateTable
CREATE TABLE "moderation_actions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "case_id" UUID,
    "action" "ModActionType" NOT NULL,
    "actor_type" "ModActorType" NOT NULL,
    "actor_id" UUID,
    "actor_username" VARCHAR(20),
    "target_user_id" UUID,
    "target_username" VARCHAR(20) NOT NULL,
    "case_first_report_at" TIMESTAMPTZ(3),
    "case_resolved_at" TIMESTAMPTZ(3),
    "conflict_flag" "ConflictFlag" NOT NULL DEFAULT 'NONE',
    "share_restored" BOOLEAN NOT NULL DEFAULT false,
    "report_count" SMALLINT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retention_starts_at" TIMESTAMPTZ(3),

    CONSTRAINT "moderation_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "moderator_alert_states" (
    "moderator_id" UUID NOT NULL,
    "last_email_at" TIMESTAMPTZ(3),

    CONSTRAINT "moderator_alert_states_pkey" PRIMARY KEY ("moderator_id")
);

-- CreateTable
CREATE TABLE "moderator_case_alerts" (
    "moderator_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "kind" "ModeratorAlertKind" NOT NULL,
    "sent_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "moderator_case_alerts_pkey" PRIMARY KEY ("moderator_id","case_id","kind")
);

-- CreateTable
CREATE TABLE "banned_words" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "term" VARCHAR(64) NOT NULL,
    "match_mode" "BannedWordMatch" NOT NULL DEFAULT 'WHOLE_WORD',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "banned_words_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ops_alert_states" (
    "alert_key" VARCHAR(32) NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT false,
    "last_value" DECIMAL(6,2),
    "last_triggered_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_alert_states_pkey" PRIMARY KEY ("alert_key")
);

-- CreateTable
CREATE TABLE "ops_alert_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "alert_key" VARCHAR(32) NOT NULL,
    "value" DECIMAL(6,2),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "owner_email_sent_at" TIMESTAMPTZ(3),

    CONSTRAINT "ops_alert_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ops_daily_measurements" (
    "day" DATE NOT NULL,
    "disk_used_percent" DECIMAL(5,2) NOT NULL,
    "media_total_bytes" BIGINT NOT NULL,
    "media_share_bytes" BIGINT NOT NULL,
    "db_size_bytes" BIGINT,
    "measured_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ops_daily_measurements_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "ops_daily_counters" (
    "day" DATE NOT NULL,
    "counter_key" VARCHAR(48) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ops_daily_counters_pkey" PRIMARY KEY ("day","counter_key")
);

-- CreateTable
CREATE TABLE "client_errors" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "fingerprint" BYTEA NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "stack" VARCHAR(6000) NOT NULL DEFAULT '',
    "app_version" VARCHAR(32) NOT NULL,
    "os_version" VARCHAR(32) NOT NULL,
    "screen" VARCHAR(64) NOT NULL,
    "occurrence_count" INTEGER NOT NULL DEFAULT 1,
    "first_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_errors_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "usernames_reserved_until_idx" ON "usernames"("reserved_until") WHERE (reserved_until IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key_key" ON "users"("username_key");

-- CreateIndex
CREATE INDEX "users_suspended_list_idx" ON "users"("suspended_at" DESC, "id" DESC) WHERE (suspended_at IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "users_single_owner_key" ON "users"("role") WHERE (role = 'OWNER');

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "legal_acceptances_user_document_version_key" ON "legal_acceptances"("user_id", "document", "version");

-- CreateIndex
CREATE INDEX "location_consent_events_user_created_idx" ON "location_consent_events"("user_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "verification_codes_active_count_idx" ON "verification_codes"("target_email_hmac", "purpose", "expires_at") WHERE (is_decoy = false);

-- CreateIndex
CREATE INDEX "verification_codes_user_id_idx" ON "verification_codes"("user_id");

-- CreateIndex
CREATE INDEX "verification_codes_expires_at_idx" ON "verification_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "verification_codes_email_purpose_ip_key" ON "verification_codes"("target_email_hmac", "purpose", "requester_ip_hmac");

-- CreateIndex
CREATE INDEX "code_ip_lockouts_updated_at_idx" ON "code_ip_lockouts"("updated_at");

-- CreateIndex
CREATE INDEX "email_block_list_expires_at_idx" ON "email_block_list"("expires_at");

-- CreateIndex
CREATE INDEX "rate_limit_counters_expires_at_idx" ON "rate_limit_counters"("expires_at");

-- CreateIndex
CREATE INDEX "wardrobe_items_owner_created_idx" ON "wardrobe_items"("owner_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "wardrobe_items_owner_source_hash_idx" ON "wardrobe_items"("owner_id", "source_hash");

-- CreateIndex
CREATE INDEX "wardrobe_items_failed_idx" ON "wardrobe_items"("updated_at") WHERE (status = 'FAILED');

-- CreateIndex
CREATE INDEX "wardrobe_items_processing_idx" ON "wardrobe_items"("owner_id", "created_at") WHERE (status = 'PROCESSING');

-- CreateIndex
CREATE INDEX "wardrobe_items_cleanup_pending_idx" ON "wardrobe_items"("ready_at") WHERE (cleanup_status = 'PENDING');

-- CreateIndex
CREATE UNIQUE INDEX "wardrobe_items_owner_upload_key" ON "wardrobe_items"("owner_id", "client_upload_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_wardrobe_item_id_key" ON "media_files"("wardrobe_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_cutout_item_id_key" ON "media_files"("cutout_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_share_id_key" ON "media_files"("share_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_share_item_copy_id_key" ON "media_files"("share_item_copy_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_files_storage_key_key" ON "media_files"("storage_key");

-- CreateIndex
CREATE INDEX "media_files_owner_id_idx" ON "media_files"("owner_id");

-- CreateIndex
CREATE INDEX "media_files_unprocessed_idx" ON "media_files"("created_at") WHERE (processed_at IS NULL);

-- CreateIndex
CREATE INDEX "media_files_cutout_processing_idx" ON "media_files"("owner_id") WHERE (kind = 'ITEM_CUTOUT' AND processed_at IS NULL);

-- CreateIndex
CREATE INDEX "outfit_feedback_liked_idx" ON "outfit_feedback"("user_id", "updated_at" DESC, "id" DESC) WHERE (verdict = 'LIKE');

-- CreateIndex
CREATE UNIQUE INDEX "outfit_feedback_user_key_key" ON "outfit_feedback"("user_id", "outfit_key");

-- CreateIndex
CREATE INDEX "outfit_feedback_items_item_idx" ON "outfit_feedback_items"("wardrobe_item_id");

-- CreateIndex
CREATE INDEX "wear_logs_user_created_idx" ON "wear_logs"("user_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "wear_logs_user_date_key_key" ON "wear_logs"("user_id", "local_date", "outfit_key");

-- CreateIndex
CREATE INDEX "wear_log_items_item_idx" ON "wear_log_items"("wardrobe_item_id");

-- CreateIndex
CREATE INDEX "shares_wear_log_id_idx" ON "shares"("wear_log_id");

-- CreateIndex
CREATE INDEX "shares_failed_idx" ON "shares"("updated_at") WHERE (status = 'FAILED');

-- CreateIndex
CREATE INDEX "shares_processing_idx" ON "shares"("author_id", "created_at") WHERE (status = 'PROCESSING');

-- CreateIndex
CREATE INDEX "shares_author_feed_idx" ON "shares"("author_id", "created_at" DESC, "id" DESC) WHERE (status = 'READY');

-- CreateIndex
CREATE UNIQUE INDEX "shares_author_client_request_key" ON "shares"("author_id", "client_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "shares_wear_log_active_key" ON "shares"("wear_log_id") WHERE (status <> 'FAILED');

-- CreateIndex
CREATE INDEX "share_item_copies_item_idx" ON "share_item_copies"("wardrobe_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "share_item_copies_share_item_key" ON "share_item_copies"("share_id", "wardrobe_item_id");

-- CreateIndex
CREATE INDEX "share_likes_list_idx" ON "share_likes"("share_id", "created_at" DESC, "user_id" DESC);

-- CreateIndex
CREATE INDEX "share_likes_user_id_idx" ON "share_likes"("user_id");

-- CreateIndex
CREATE INDEX "hidden_shares_share_id_idx" ON "hidden_shares"("share_id");

-- CreateIndex
CREATE INDEX "friend_requests_inbox_idx" ON "friend_requests"("recipient_id", "created_at" DESC, "id" DESC) WHERE (status = 'PENDING');

-- CreateIndex
CREATE INDEX "friend_requests_sender_created_idx" ON "friend_requests"("sender_id", "created_at");

-- CreateIndex
CREATE INDEX "friend_requests_recipient_sender_idx" ON "friend_requests"("recipient_id", "sender_id", "created_at");

-- CreateIndex
CREATE INDEX "friend_requests_resolved_at_idx" ON "friend_requests"("resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "friend_requests_pending_pair_key" ON "friend_requests"("sender_id", "recipient_id") WHERE (status = 'PENDING');

-- CreateIndex
CREATE INDEX "friendships_high_low_idx" ON "friendships"("user_high_id", "user_low_id");

-- CreateIndex
CREATE INDEX "user_blocks_list_idx" ON "user_blocks"("blocker_id", "created_at" DESC, "blocked_id" DESC);

-- CreateIndex
CREATE INDEX "user_blocks_blocked_idx" ON "user_blocks"("blocked_id", "blocker_id");

-- CreateIndex
CREATE INDEX "notifications_list_idx" ON "notifications"("recipient_id", "sort_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "notifications_unread_idx" ON "notifications"("recipient_id") WHERE (read_at IS NULL);

-- CreateIndex
CREATE INDEX "notifications_share_id_idx" ON "notifications"("share_id");

-- CreateIndex
CREATE INDEX "notifications_actor_id_idx" ON "notifications"("actor_id");

-- CreateIndex
CREATE INDEX "notifications_sort_at_idx" ON "notifications"("sort_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_share_like_key" ON "notifications"("share_id") WHERE (type = 'SHARE_LIKE');

-- CreateIndex
CREATE UNIQUE INDEX "notifications_new_share_key" ON "notifications"("recipient_id", "share_id") WHERE (type = 'FRIEND_NEW_SHARE');

-- CreateIndex
CREATE INDEX "moderation_cases_open_list_idx" ON "moderation_cases"("first_report_at", "id") WHERE (status = 'OPEN');

-- CreateIndex
CREATE INDEX "moderation_cases_resolved_at_idx" ON "moderation_cases"("resolved_at") WHERE (status = 'RESOLVED');

-- CreateIndex
CREATE INDEX "moderation_cases_target_user_idx" ON "moderation_cases"("target_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_cases_id_type_key" ON "moderation_cases"("id", "target_type");

-- CreateIndex
CREATE UNIQUE INDEX "moderation_cases_open_share_key" ON "moderation_cases"("share_id") WHERE (status = 'OPEN');

-- CreateIndex
CREATE UNIQUE INDEX "moderation_cases_open_user_key" ON "moderation_cases"("target_user_id") WHERE (status = 'OPEN' AND target_type = 'USER');

-- CreateIndex
CREATE INDEX "reports_reporter_created_idx" ON "reports"("reporter_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "reports_case_reporter_key" ON "reports"("case_id", "reporter_id");

-- CreateIndex
CREATE INDEX "report_shares_share_idx" ON "report_shares"("share_id", "report_id");

-- CreateIndex
CREATE INDEX "moderation_actions_retention_idx" ON "moderation_actions"("retention_starts_at");

-- CreateIndex
CREATE INDEX "moderation_actions_open_suspension_idx" ON "moderation_actions"("target_user_id") WHERE (action = 'SUSPEND_ACCOUNT' AND retention_starts_at IS NULL);

-- CreateIndex
CREATE INDEX "moderation_actions_case_actor_idx" ON "moderation_actions"("case_id", "actor_id", "action");

-- CreateIndex
CREATE INDEX "moderation_actions_actor_idx" ON "moderation_actions"("actor_id");

-- CreateIndex
CREATE INDEX "moderator_case_alerts_case_idx" ON "moderator_case_alerts"("case_id");

-- CreateIndex
CREATE UNIQUE INDEX "banned_words_term_key" ON "banned_words"("term");

-- CreateIndex
CREATE INDEX "ops_alert_events_created_idx" ON "ops_alert_events"("created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "client_errors_fingerprint_idx" ON "client_errors"("fingerprint", "first_seen_at" DESC);

-- CreateIndex
CREATE INDEX "client_errors_first_seen_idx" ON "client_errors"("first_seen_at");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_username_key_fkey" FOREIGN KEY ("username_key") REFERENCES "usernames"("username_key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_suspended_by_id_fkey" FOREIGN KEY ("suspended_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_acceptances" ADD CONSTRAINT "legal_acceptances_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "location_consent_events" ADD CONSTRAINT "location_consent_events_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "verification_codes" ADD CONSTRAINT "verification_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wardrobe_items" ADD CONSTRAINT "wardrobe_items_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_wardrobe_item_id_fkey" FOREIGN KEY ("wardrobe_item_id") REFERENCES "wardrobe_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_cutout_item_id_fkey" FOREIGN KEY ("cutout_item_id") REFERENCES "wardrobe_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_files" ADD CONSTRAINT "media_files_share_item_copy_id_fkey" FOREIGN KEY ("share_item_copy_id") REFERENCES "share_item_copies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outfit_feedback" ADD CONSTRAINT "outfit_feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outfit_feedback_items" ADD CONSTRAINT "outfit_feedback_items_feedback_id_fkey" FOREIGN KEY ("feedback_id") REFERENCES "outfit_feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outfit_feedback_items" ADD CONSTRAINT "outfit_feedback_items_wardrobe_item_id_fkey" FOREIGN KEY ("wardrobe_item_id") REFERENCES "wardrobe_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outfit_impressions" ADD CONSTRAINT "outfit_impressions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wear_logs" ADD CONSTRAINT "wear_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wear_log_items" ADD CONSTRAINT "wear_log_items_wear_log_id_fkey" FOREIGN KEY ("wear_log_id") REFERENCES "wear_logs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wear_log_items" ADD CONSTRAINT "wear_log_items_wardrobe_item_id_fkey" FOREIGN KEY ("wardrobe_item_id") REFERENCES "wardrobe_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shares" ADD CONSTRAINT "shares_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shares" ADD CONSTRAINT "shares_wear_log_id_fkey" FOREIGN KEY ("wear_log_id") REFERENCES "wear_logs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_item_copies" ADD CONSTRAINT "share_item_copies_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_item_copies" ADD CONSTRAINT "share_item_copies_wardrobe_item_id_fkey" FOREIGN KEY ("wardrobe_item_id") REFERENCES "wardrobe_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_likes" ADD CONSTRAINT "share_likes_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "share_likes" ADD CONSTRAINT "share_likes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hidden_shares" ADD CONSTRAINT "hidden_shares_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hidden_shares" ADD CONSTRAINT "hidden_shares_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_low_id_fkey" FOREIGN KEY ("user_low_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "friendships" ADD CONSTRAINT "friendships_user_high_id_fkey" FOREIGN KEY ("user_high_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocker_id_fkey" FOREIGN KEY ("blocker_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_blocks" ADD CONSTRAINT "user_blocks_blocked_id_fkey" FOREIGN KEY ("blocked_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_recipient_id_fkey" FOREIGN KEY ("recipient_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_cases" ADD CONSTRAINT "moderation_cases_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_case_id_target_type_fkey" FOREIGN KEY ("case_id", "target_type") REFERENCES "moderation_cases"("id", "target_type") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_shares" ADD CONSTRAINT "report_shares_report_id_fkey" FOREIGN KEY ("report_id") REFERENCES "reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_shares" ADD CONSTRAINT "report_shares_share_id_fkey" FOREIGN KEY ("share_id") REFERENCES "shares"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "moderation_cases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_target_user_id_fkey" FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderator_alert_states" ADD CONSTRAINT "moderator_alert_states_moderator_id_fkey" FOREIGN KEY ("moderator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderator_case_alerts" ADD CONSTRAINT "moderator_case_alerts_moderator_id_fkey" FOREIGN KEY ("moderator_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "moderator_case_alerts" ADD CONSTRAINT "moderator_case_alerts_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "moderation_cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- =====================================================================================
-- Elle eklenen bölüm (Prisma şemada ifade edemez; diff görmez, sonraki migration'larda kaybolmaz)
-- =====================================================================================

-- ---------- 3.1 Hesap ve oturum ----------

ALTER TABLE "usernames"
  ADD CONSTRAINT "usernames_key_format_chk" CHECK (username_key ~ '^[a-z0-9_]{3,20}$'),
  ADD CONSTRAINT "usernames_lock_vs_reservation_chk" CHECK (account_deleted_at IS NULL OR reserved_until IS NULL),
  ADD CONSTRAINT "usernames_reserved_window_chk" CHECK (reserved_until IS NULL OR (reserved_until > created_at AND reserved_until <= created_at + interval '25 hours')),
  ADD CONSTRAINT "usernames_key_hash_chk" CHECK (reserved_by_key_hash IS NULL OR (octet_length(reserved_by_key_hash) = 32 AND reserved_until IS NOT NULL));

ALTER TABLE "users"
  ADD CONSTRAINT "users_email_lowercase_chk" CHECK (email !~ '[A-Z]'),
  ADD CONSTRAINT "users_email_format_chk" CHECK (position('@' in email) > 1),
  ADD CONSTRAINT "users_username_format_chk" CHECK (username ~ '^[A-Za-z0-9_]{3,20}$'),
  ADD CONSTRAINT "users_username_key_chk" CHECK (username_key = lower(username)),
  ADD CONSTRAINT "users_display_name_chk" CHECK (char_length(display_name) BETWEEN 1 AND 40 AND display_name ~ '\S'),
  ADD CONSTRAINT "users_suspended_consistency_chk" CHECK (suspended_at IS NULL OR role = 'USER'),
  ADD CONSTRAINT "users_suspended_by_chk" CHECK (suspended_by_id IS NULL OR suspended_at IS NOT NULL),
  ADD CONSTRAINT "users_suspended_was_moderator_chk" CHECK (suspended_at IS NOT NULL OR NOT suspended_was_moderator);

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_token_hash_len_chk" CHECK (octet_length(token_hash) = 32),
  ADD CONSTRAINT "sessions_absolute_chk" CHECK (absolute_expires_at IS NULL OR expires_at <= absolute_expires_at);

ALTER TABLE "user_preferences"
  ADD CONSTRAINT "user_preferences_city_id_chk" CHECK (city_id IS NULL OR city_id > 0),
  ADD CONSTRAINT "user_preferences_avatar_id_chk" CHECK (avatar_id IS NULL OR avatar_id BETWEEN 1 AND 20);

ALTER TABLE "legal_acceptances"
  ADD CONSTRAINT "legal_acceptances_version_chk" CHECK (version > 0);

ALTER TABLE "location_consent_events"
  ADD CONSTRAINT "location_consent_events_text_version_chk" CHECK (text_version > 0);

-- ---------- 3.2 Kodlar, sınırlar ve engel listesi ----------

ALTER TABLE "verification_codes"
  ADD CONSTRAINT "verification_codes_hmac_len_chk" CHECK (octet_length(target_email_hmac) = 32 AND octet_length(code_hmac) = 32 AND octet_length(requester_ip_hmac) = 32),
  ADD CONSTRAINT "verification_codes_attempt_count_chk" CHECK (attempt_count BETWEEN 0 AND 5),
  ADD CONSTRAINT "verification_codes_expiry_chk" CHECK (expires_at > created_at),
  ADD CONSTRAINT "verification_codes_ttl_chk" CHECK (expires_at <= created_at + interval '1 hour'),
  ADD CONSTRAINT "verification_codes_state_chk" CHECK (consumed_at IS NULL OR locked_at IS NULL),
  ADD CONSTRAINT "verification_codes_locked_chk" CHECK (locked_at IS NULL OR attempt_count = 5),
  ADD CONSTRAINT "verification_codes_decoy_chk" CHECK (is_decoy = (user_id IS NULL)),
  ADD CONSTRAINT "verification_codes_decoy_unconsumed_chk" CHECK (NOT is_decoy OR consumed_at IS NULL);

ALTER TABLE "code_ip_lockouts"
  ADD CONSTRAINT "code_ip_lockouts_hmac_len_chk" CHECK (octet_length(target_email_hmac) = 32 AND octet_length(requester_ip_hmac) = 32),
  ADD CONSTRAINT "code_ip_lockouts_consecutive_chk" CHECK (consecutive_locked BETWEEN 0 AND 3);

ALTER TABLE "email_code_cap_streaks"
  ADD CONSTRAINT "email_code_cap_streaks_hmac_len_chk" CHECK (octet_length(target_email_hmac) = 32),
  ADD CONSTRAINT "email_code_cap_streaks_streak_chk" CHECK (streak_days >= 1);

ALTER TABLE "code_email_blocks"
  ADD CONSTRAINT "code_email_blocks_hmac_len_chk" CHECK (octet_length(target_email_hmac) = 32),
  ADD CONSTRAINT "code_email_blocks_duration_chk" CHECK (blocked_until > created_at AND blocked_until <= created_at + interval '30 days');

ALTER TABLE "email_block_list"
  ADD CONSTRAINT "email_block_list_hmac_len_chk" CHECK (octet_length(email_hmac) = 32),
  ADD CONSTRAINT "email_block_list_expires_chk" CHECK (expires_at > created_at);

ALTER TABLE "rate_limit_counters"
  ADD CONSTRAINT "rate_limit_counters_key_hash_len_chk" CHECK (octet_length(key_hash) = 32),
  ADD CONSTRAINT "rate_limit_counters_count_chk" CHECK (count >= 0),
  ADD CONSTRAINT "rate_limit_counters_ip_retention_chk" CHECK (key_type NOT IN ('IP', 'IDENTIFIER_IP', 'TARGET_EMAIL_IP', 'IP_BLOCK_24') OR expires_at <= window_start + interval '25 hours'),
  ADD CONSTRAINT "rate_limit_counters_retention_chk" CHECK (expires_at <= window_start + interval '8 days'),
  ADD CONSTRAINT "rate_limit_counters_rule_format_chk" CHECK (rule ~ '^[a-z0-9_]{1,35}$');

ALTER TABLE "email_daily_usage"
  ADD CONSTRAINT "email_daily_usage_total_chk" CHECK (total_count >= 0),
  ADD CONSTRAINT "email_daily_usage_registration_chk" CHECK (registration_count BETWEEN 0 AND total_count);

-- ---------- 3.3 Gardırop ve medya ----------

-- Prisma skaler liste kolonlarını NULL olabilir yaratır; schema.md "Boş? hayır" der. NULL dizi
-- cardinality() ile NULL döndüğü için colors_len/tagged CHECK'lerini etkisizleştirirdi.
-- Prisma diff dizi kolonlarının NOT NULL'unu görmez (denendi: drift yok), kaybolmaz.
ALTER TABLE "wardrobe_items"
  ALTER COLUMN "colors" SET NOT NULL,
  ALTER COLUMN "seasons" SET NOT NULL,
  ALTER COLUMN "activities" SET NOT NULL,
  ADD CONSTRAINT "wardrobe_items_colors_len_chk" CHECK (cardinality(colors) <= 2),
  ADD CONSTRAINT "wardrobe_items_tagged_chk" CHECK (is_tagged = (category IS NOT NULL AND cardinality(colors) >= 1 AND cardinality(seasons) >= 1)),
  ADD CONSTRAINT "wardrobe_items_source_hash_len_chk" CHECK (source_hash IS NULL OR octet_length(source_hash) = 32),
  ADD CONSTRAINT "wardrobe_items_open_attempts_chk" CHECK (open_attempts BETWEEN 0 AND 10),
  ADD CONSTRAINT "wardrobe_items_cleanup_status_chk" CHECK ((status = 'READY') = (cleanup_status IS NOT NULL)),
  ADD CONSTRAINT "wardrobe_items_ready_at_chk" CHECK ((status = 'READY') = (ready_at IS NOT NULL)),
  -- IS NOT DISTINCT FROM: cleanup_status NULL iken (FAILED parça) düz "=" NULL verir ve CHECK geçerdi.
  ADD CONSTRAINT "wardrobe_items_install_hash_chk" CHECK (uploader_install_hash IS NULL OR (octet_length(uploader_install_hash) = 32 AND (status = 'PROCESSING' OR cleanup_status IS NOT DISTINCT FROM 'PENDING'))),
  ADD CONSTRAINT "wardrobe_items_cutout_attempts_chk" CHECK (cutout_open_attempts BETWEEN 0 AND 10);

ALTER TABLE "media_files"
  ADD CONSTRAINT "media_files_owner_link_chk" CHECK (
    num_nonnulls(wardrobe_item_id, cutout_item_id, share_id, share_item_copy_id) = 1
    AND (
         (kind = 'ITEM_PHOTO' AND wardrobe_item_id IS NOT NULL)
      OR (kind = 'ITEM_CUTOUT' AND cutout_item_id IS NOT NULL)
      OR (kind = 'SHARE_PHOTO' AND share_id IS NOT NULL)
      OR (kind = 'SHARE_ITEM_COPY' AND share_item_copy_id IS NOT NULL)
    )
  ),
  ADD CONSTRAINT "media_files_copy_small_only_chk" CHECK (kind <> 'SHARE_ITEM_COPY' OR large_bytes = 0),
  ADD CONSTRAINT "media_files_processed_chk" CHECK (processed_at IS NULL OR upload_key IS NULL),
  ADD CONSTRAINT "media_files_storage_key_chk" CHECK (storage_key ~ '^(items|cutouts|shares|copies)/[0-9a-f]{32}$'),
  ADD CONSTRAINT "media_files_upload_key_chk" CHECK (upload_key IS NULL OR upload_key ~ '^uploads/[0-9a-f]{32}$'),
  ADD CONSTRAINT "media_files_dimensions_chk" CHECK ((width IS NULL OR width > 0) AND (height IS NULL OR height > 0)),
  ADD CONSTRAINT "media_files_bytes_chk" CHECK (large_bytes >= 0 AND small_bytes >= 0);

-- media_usage: tek satır. Sayaçlarda CHECK >= 0 bilerek YOK (schema.md 3.3 Not).
ALTER TABLE "media_usage"
  ADD CONSTRAINT "media_usage_singleton_chk" CHECK (id = 1);

-- ---------- 3.4 Öneri, geri bildirim ve geçmiş ----------

ALTER TABLE "outfit_feedback"
  ADD CONSTRAINT "outfit_feedback_outfit_key_len_chk" CHECK (octet_length(outfit_key) = 32);

ALTER TABLE "outfit_impressions"
  ADD CONSTRAINT "outfit_impressions_outfit_key_len_chk" CHECK (octet_length(outfit_key) = 32);

ALTER TABLE "wear_logs"
  ADD CONSTRAINT "wear_logs_outfit_key_len_chk" CHECK (octet_length(outfit_key) = 32),
  ADD CONSTRAINT "wear_logs_temp_range_chk" CHECK (temp_max_c IS NULL OR temp_max_c BETWEEN -80 AND 70),
  ADD CONSTRAINT "wear_logs_weather_chk" CHECK (
       (temp_max_c IS NOT NULL AND precipitation IS NOT NULL AND manual_season IS NULL)
    OR (temp_max_c IS NULL AND precipitation IS NULL AND manual_season IS NOT NULL)
  );

-- ---------- 3.5 Paylaşım ve beğeni ----------

ALTER TABLE "shares"
  ADD CONSTRAINT "shares_caption_len_chk" CHECK (char_length(caption) <= 2200),
  ADD CONSTRAINT "shares_temp_range_chk" CHECK (temp_max_c IS NULL OR temp_max_c BETWEEN -80 AND 70),
  ADD CONSTRAINT "shares_weather_chk" CHECK (
       (temp_max_c IS NOT NULL AND precipitation IS NOT NULL AND manual_season IS NULL)
    OR (temp_max_c IS NULL AND precipitation IS NULL AND manual_season IS NOT NULL)
  ),
  ADD CONSTRAINT "shares_auto_hidden_chk" CHECK ((visibility = 'AUTO_HIDDEN') = (auto_hidden_at IS NOT NULL)),
  ADD CONSTRAINT "shares_open_attempts_chk" CHECK (open_attempts BETWEEN 0 AND 10);

ALTER TABLE "share_item_copies"
  ADD CONSTRAINT "share_item_copies_position_chk" CHECK (position BETWEEN 0 AND 9);

-- ---------- 3.6 Arkadaşlık ve engelleme ----------

ALTER TABLE "friend_requests"
  ADD CONSTRAINT "friend_requests_not_self_chk" CHECK (sender_id <> recipient_id),
  ADD CONSTRAINT "friend_requests_resolved_chk" CHECK ((status = 'PENDING') = (resolved_at IS NULL));

ALTER TABLE "friendships"
  ADD CONSTRAINT "friendships_order_chk" CHECK (user_low_id < user_high_id);

ALTER TABLE "user_blocks"
  ADD CONSTRAINT "user_blocks_not_self_chk" CHECK (blocker_id <> blocked_id);

-- ---------- 3.7 Bildirimler ----------

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_shape_chk" CHECK (
       (type = 'SHARE_LIKE' AND share_id IS NOT NULL AND actor_id IS NULL)
    OR (type = 'FRIEND_NEW_SHARE' AND share_id IS NOT NULL AND actor_id IS NOT NULL)
    OR (type = 'FRIEND_REQUEST_ACCEPTED' AND actor_id IS NOT NULL AND share_id IS NULL)
    OR (type = 'SHARE_REMOVED' AND share_id IS NULL AND actor_id IS NULL)
  );

-- ---------- 3.8 Moderasyon ----------

ALTER TABLE "moderation_cases"
  ADD CONSTRAINT "moderation_cases_target_chk" CHECK ((target_type = 'SHARE' OR share_id IS NULL) AND (target_type = 'SHARE' OR auto_hidden_at IS NULL)),
  ADD CONSTRAINT "moderation_cases_state_chk" CHECK ((status = 'OPEN') = (resolved_at IS NULL) AND (status = 'OPEN') = (outcome IS NULL)),
  ADD CONSTRAINT "moderation_cases_deleted_chk" CHECK (content_deleted_at IS NULL OR auto_hidden_at IS NOT NULL),
  ADD CONSTRAINT "moderation_cases_resolver_chk" CHECK (resolved_by_id IS NULL OR status = 'RESOLVED');

ALTER TABLE "reports"
  ADD CONSTRAINT "reports_reason_chk" CHECK (
       (target_type = 'SHARE' AND reason IN ('NUDITY_SEXUAL', 'HARASSMENT', 'HATE_SPEECH', 'VIOLENCE', 'SPAM', 'OTHER'))
    OR (target_type = 'USER' AND reason IN ('INAPPROPRIATE_NAME', 'INAPPROPRIATE_SHARES', 'HARASSMENT', 'SPAM_OR_FAKE_ACCOUNT', 'OTHER'))
  ),
  ADD CONSTRAINT "reports_description_len_chk" CHECK (char_length(description) <= 500),
  ADD CONSTRAINT "reports_friend_requests_chk" CHECK ((target_type = 'USER') = (friend_requests_30d IS NOT NULL) AND (friend_requests_30d IS NULL OR friend_requests_30d >= 0));

ALTER TABLE "moderation_actions"
  ADD CONSTRAINT "moderation_actions_actor_chk" CHECK ((actor_type = 'SYSTEM') = (action = 'AUTO_HIDE') AND (actor_type = 'SYSTEM' OR actor_username IS NOT NULL)),
  ADD CONSTRAINT "moderation_actions_retention_chk" CHECK (action = 'SUSPEND_ACCOUNT' OR retention_starts_at IS NOT NULL),
  ADD CONSTRAINT "moderation_actions_share_restored_chk" CHECK (share_restored = false OR action = 'DISMISS'),
  ADD CONSTRAINT "moderation_actions_report_count_chk" CHECK (report_count IS NULL OR action = 'AUTO_HIDE');

ALTER TABLE "banned_words"
  ADD CONSTRAINT "banned_words_term_format_chk" CHECK (term ~ '^[a-z0-9]+( [a-z0-9]+)*$');

-- ---------- 3.9 İşletim ----------

ALTER TABLE "client_errors"
  ADD CONSTRAINT "client_errors_fingerprint_len_chk" CHECK (octet_length(fingerprint) = 32),
  ADD CONSTRAINT "client_errors_screen_chk" CHECK (screen ~ '^[a-z0-9/_-]+$'),
  ADD CONSTRAINT "client_errors_occurrence_chk" CHECK (occurrence_count >= 1);

-- ---------- Başlangıç verisi ----------

-- media_usage tek satırı (schema.md 3.3); trigger (media_accounting migration'ı) bunu günceller.
INSERT INTO "media_usage" ("id") VALUES (1);
