// Paste your two Supabase settings between the quotes, then save.
// Find them in Supabase: Project Settings › API Keys (and Project Settings › Data API for the URL).
// Both are meant to be public: the database's security rules decide who can see and change what.
window.GUILD_CONFIG = {
  supabaseUrl: 'PASTE_PROJECT_URL_HERE',   // looks like https://abcdefghijklmnop.supabase.co
  supabaseKey: 'PASTE_PUBLISHABLE_KEY_HERE', // starts with sb_publishable_ (older projects: a long key called anon public)
  guildName: 'Dungeons After Midnight'
};
