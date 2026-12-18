const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').trim();
const SUPABASE_PUBLISHABLE_KEY = String(process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
const SUPABASE_SECRET_KEY = String(process.env.SUPABASE_SECRET_KEY || '').trim();

const isSupabaseConfigured = Boolean(
  SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && SUPABASE_SECRET_KEY
);

const STATELESS_AUTH_OPTIONS = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false
  }
};

// Public/publishable client for user sign-up, sign-in, and token refresh
const supabaseAuth = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, STATELESS_AUTH_OPTIONS)
  : null;

// Server-only admin client for auth.getUser(token) verification and RLS-bypassed DB queries
// NEVER expose SUPABASE_SECRET_KEY to /public
const supabaseAdmin = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, STATELESS_AUTH_OPTIONS)
  : null;

/**
 * Creates a fresh stateless publishable client per auth request so concurrent
 * signInWithPassword / refreshSession calls never share in-memory session state.
 */
function createStatelessAuthClient() {
  if (!isSupabaseConfigured) return null;
  return createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, STATELESS_AUTH_OPTIONS);
}

module.exports = {
  isSupabaseConfigured,
  supabaseAuth,
  supabaseAdmin,
  createStatelessAuthClient
};
