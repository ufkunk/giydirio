-- Geri alma: 20261214000000_init (Prisma bunu uygulamaz; elle çalıştırılır).
-- Önce 20261214000100_media_accounting/down.sql çalıştırılır (atlanırsa bu betik trigger
-- fonksiyonunu da düşürür).
-- BÜTÜN Kombin tablolarını ve enum'larını düşürür. Korumalıdır: kullanıcı verisi (hesap, ad
-- sicili, parça, medya, paylaşım) varsa hiçbir şey değiştirmeden HATA ile durur. Veri varken
-- geri almak bilinçli bir karardır: önce pg_dump, sonra veri silinir. pgboss şemasına dokunmaz.
-- Ardından: DELETE FROM _prisma_migrations WHERE migration_name = '20261214000000_init';
BEGIN;

LOCK TABLE usernames, users, wardrobe_items, media_files, shares IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT (SELECT count(*) FROM usernames) + (SELECT count(*) FROM users)
       + (SELECT count(*) FROM wardrobe_items) + (SELECT count(*) FROM media_files)
       + (SELECT count(*) FROM shares)
    INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'kombin init down: % kullanici/icerik satiri var; once yedek alip veriyi silin.', n;
  END IF;
END $$;

DROP TABLE IF EXISTS
  client_errors, ops_daily_counters, ops_daily_measurements, ops_alert_events, ops_alert_states,
  banned_words, moderator_case_alerts, moderator_alert_states, moderation_actions, report_shares,
  reports, moderation_cases, notifications, user_blocks, friendships, friend_requests,
  hidden_shares, share_likes, share_item_copies, shares, wear_log_items, wear_logs,
  outfit_impressions, outfit_feedback_items, outfit_feedback, media_deletion_queue, media_usage,
  media_files, wardrobe_items, email_daily_usage, rate_limit_counters, email_block_list,
  code_email_blocks, email_code_cap_streaks, code_ip_lockouts, verification_codes,
  location_consent_events, legal_acceptances, user_preferences, sessions, users, usernames
  CASCADE;

-- media_accounting/down.sql atlanmışsa trigger tabloyla gider ama fonksiyon kalırdı.
DROP FUNCTION IF EXISTS media_files_accounting();

DROP TYPE IF EXISTS
  "UserRole", "LegalDocument", "ConsentAction", "CodePurpose", "RateLimitKeyType", "ItemCategory",
  "ItemColor", "Season", "Activity", "ProcessingStatus", "MediaKind", "CleanupStatus", "ItemView",
  "OutfitVerdict", "ShareVisibility", "FriendRequestStatus", "NotificationType", "CaseTargetType",
  "CaseStatus", "CaseOutcome", "ReportReason", "ModActionType", "ModActorType", "ConflictFlag",
  "BannedWordMatch", "ModeratorAlertKind";

COMMIT;
