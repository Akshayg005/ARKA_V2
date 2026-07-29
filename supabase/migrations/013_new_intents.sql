-- Migration: Add extra voice intents for navigation
INSERT INTO voice_intents (intent_key, target_feature, phrases, required_permissions, priority, speak_on_start)
VALUES
  ('call_someone', 'patient_call', ARRAY['call someone', 'phone someone', 'make a call', 'call family', 'kisi ko call karo'], ARRAY[]::TEXT[], 10, 'Opening contacts.'),
  ('my_medicines', 'patient_medicines', ARRAY['my medicines', 'show my medicines', 'medicines', 'did i take my medicine', 'pills', 'dawai', 'mera dawai'], ARRAY[]::TEXT[], 10, 'Opening medicines.'),
  ('go_home', 'home', ARRAY['go home', 'home', 'main menu', 'ghar', 'wapas jao'], ARRAY[]::TEXT[], 5, 'Going home.'),
  ('open_dashboard', 'dashboard', ARRAY['open dashboard', 'dashboard', 'settings'], ARRAY[]::TEXT[], 5, 'Opening dashboard.')
ON CONFLICT (intent_key) DO NOTHING;
