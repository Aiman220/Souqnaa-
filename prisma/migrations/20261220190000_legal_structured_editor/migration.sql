-- SOUQNAA Legal CMS Structured Document Editor Extension Migration
-- DO NOT APPLY TO PRODUCTION WITHOUT EXPLICIT AUTHORIZATION.
-- Safe, additive columns on legal_document_versions + granular legal permissions.

ALTER TABLE "legal_document_versions"
  ADD COLUMN IF NOT EXISTS "structuredJsonAr" TEXT,
  ADD COLUMN IF NOT EXISTS "structuredJsonEn" TEXT,
  ADD COLUMN IF NOT EXISTS "schemaVersion" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "reviewNotes" TEXT,
  ADD COLUMN IF NOT EXISTS "lastAutosavedAt" TIMESTAMP(3);

-- Optional seed of granular legal RBAC permissions (idempotent without requiring unique index on action)
INSERT INTO "Permission" ("id", "action", "description")
SELECT v."id", v."action", v."description"
FROM (
  VALUES
    (gen_random_uuid()::text, 'legal:view', 'عرض الوثائق القانونية وسجل الإصدارات والمقارنات والتدقيق'),
    (gen_random_uuid()::text, 'legal:edit', 'إنشاء وتحرير ونسخ واستعادة مسودات الوثائق القانونية'),
    (gen_random_uuid()::text, 'legal:review', 'مراجعة مسودات الوثائق القانونية وإبداء الملاحظات واعتمادها للنشر'),
    (gen_random_uuid()::text, 'legal:publish', 'نشر وجدولة وأرشفة إصدارات الوثائق القانونية')
) AS v("id", "action", "description")
WHERE NOT EXISTS (
  SELECT 1 FROM "Permission" p WHERE p."action" = v."action"
);
