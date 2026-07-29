/**
 * Centralized Supabase client service.
 * All Supabase interactions across the backend should use these exports
 * to avoid creating duplicate clients.
 */
const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
    console.error('FATAL: Missing Supabase environment variables. Check .env file.');
    process.exit(1);
}

// Public client — respects RLS, used for auth operations
const supabaseClient = createClient(supabaseUrl, supabaseAnonKey);

// Admin client — bypasses RLS, used for backend-to-DB operations
const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: {
        autoRefreshToken: false,
        persistSession: false
    }
});

module.exports = {
    supabaseClient,
    supabaseAdmin,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceKey
};
