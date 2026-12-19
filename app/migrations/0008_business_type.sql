-- Preserve the detailed business type selected during owner onboarding.
-- `kind` remains the legacy restaurant/hotel/both operational grouping.
ALTER TABLE tenants ADD COLUMN business_type TEXT NOT NULL DEFAULT 'restaurant'
  CHECK (business_type IN ('restaurant', 'cafe', 'hotel', 'resort', 'both'));
UPDATE tenants
   SET business_type = CASE
     WHEN kind = 'hotel' THEN 'hotel'
     WHEN kind = 'both' THEN 'both'
     ELSE 'restaurant'
   END;
