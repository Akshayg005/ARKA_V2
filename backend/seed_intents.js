const fs = require('fs');
const { createClient } = require('@supabase/supabase-js');

async function applyIntents() {
    const supabaseUrl = process.env.VITE_API_URL || 'http://127.0.0.1:54321';
    const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRlZmF1bHQiLCJyb2xlIjoic2VydmljZV9yb2xlIiwiaWF0IjoxNzA5NzMyMTc0LCJleHAiOjIwMjUzMDgxNzR9.uO3z_g_hK04ZJ_wL-aX05B86rTz8X-sR_L0R8O304-4'; // default local dev key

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
