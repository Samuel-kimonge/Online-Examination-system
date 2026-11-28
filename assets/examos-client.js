(() => {
  const config = window.EXAMOS_CONFIG || {};
  const supabaseLibrary = window.supabase;
  const supabase = supabaseLibrary && config.supabaseUrl && config.supabaseAnonKey
    ? supabaseLibrary.createClient(config.supabaseUrl, config.supabaseAnonKey)
    : null;

  function requireClient() {
    if (!supabase) {
      throw new Error('ExamOS is not configured. Set the Supabase URL and anon key in the frontend runtime config.');
    }
    return supabase;
  }

  async function api(path, options = {}) {
    const client = requireClient();
    const { data: { session } } = await client.auth.getSession();
    if (!session) throw new Error('Sign in before using the exam system.');

    const response = await fetch(`${(config.apiUrl || '').replace(/\/$/, '')}${path}`, {
      method: options.method || 'GET',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
    return result;
  }

  async function signIn(email, password) {
    const client = requireClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    const { data: profile, error: profileError } = await client
      .from('profiles')
      .select('role, display_name')
      .eq('id', data.user.id)
      .single();
    if (profileError) throw profileError;
    return { user: data.user, profile };
  }

  window.ExamOS = { api, signIn, supabase, configured: Boolean(supabase) };
})();