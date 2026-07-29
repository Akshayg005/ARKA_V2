/**
 * Seed the voice intent dictionary (see migration 013).
 *
 * Run manually against a database you own:
 *   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node backend/seed_intents.js
 *
 * Both are required rather than defaulted. This previously fell back to the
 * Supabase CLI's stock local service_role key — a published constant, so
 * nothing was ever secret about it, but a service_role key bypasses every
 * row-level policy in the database and one sitting in a source file is a
 * pattern worth not shipping. It also tripped the secret scanner on every run,
 * which is how a real key would have been missed among the noise.
 */
const { createClient } = require('@supabase/supabase-js');

async function applyIntents() {
    const supabaseUrl = process.env.SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!supabaseUrl || !supabaseKey) {
        console.error(
            'Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY before running this.\n' +
            'For a local stack, `supabase start` prints both.'
        );
        process.exit(1);
    }

    const supabase = createClient(supabaseUrl, supabaseKey);
    
    const intents = [
        { intent_key: 'call_someone', target_feature: 'patient_call', phrases: ['call someone', 'phone someone', 'make a call', 'call family', 'kisi ko call karo'], required_permissions: [], priority: 10, speak_on_start: 'Opening contacts.' },
        { intent_key: 'my_medicines', target_feature: 'patient_medicines', phrases: ['my medicines', 'show my medicines', 'medicines', 'did i take my medicine', 'pills', 'dawai', 'mera dawai'], required_permissions: [], priority: 10, speak_on_start: 'Opening medicines.' },
        { intent_key: 'go_home', target_feature: 'home', phrases: ['go home', 'home', 'main menu', 'ghar', 'wapas jao'], required_permissions: [], priority: 5, speak_on_start: 'Going home.' },
        { intent_key: 'open_dashboard', target_feature: 'dashboard', phrases: ['open dashboard', 'dashboard', 'settings'], required_permissions: [], priority: 5, speak_on_start: 'Opening dashboard.' }
    ];

    const { data, error } = await supabase.from('voice_intents').upsert(intents, { onConflict: 'intent_key' });
    console.log('Error:', error);
    console.log('Success applied intents!');
}

applyIntents();
