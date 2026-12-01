-- Gemini permissions are re-established by a signed, typed Server binding.
ALTER TABLE share_bindings ADD COLUMN gemini_profile_id TEXT;
ALTER TABLE share_bindings ADD COLUMN gemini_driver_id TEXT;
UPDATE shares SET enabled_gemini = 0 WHERE enabled_gemini != 0;
