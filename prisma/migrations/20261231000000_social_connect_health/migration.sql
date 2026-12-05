-- شاشة ربط السوشيال (2026-12-05): إشعار "الحساب محتاج يتربط تاني" (مرة واحدة لكل قطعة)
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SOCIAL_ACCOUNT';
