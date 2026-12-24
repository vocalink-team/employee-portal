// Deploy with verify_jwt = false: the bearer token belongs to the official site's project,
// so the gateway cannot check it. The handler checks it with the official site instead.
import { createClient } from 'npm:@supabase/supabase-js@2.118.0';
import { membersHandler } from './handler.js';

const auth = {persistSession: false, autoRefreshToken: false, detectSessionInUrl: false};
const service = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {auth});
const official = (token: string) => createClient(
  'https://qvxoxrzvxyyribqjnpkb.supabase.co', 'sb_publishable_1zOA0YpTtJkNYsmm4zXxsA_wSJpdHKe',
  {auth, global: {headers: {Authorization: 'Bearer ' + token}}}
);

Deno.serve(membersHandler({
  async officialUser(token: string) {
    const {data, error} = await official(token).auth.getUser(token);
    if (error || !data.user?.email) return null;
    // The official site has just accepted this token, so its claims can be read.
    // Tokens issued to linked services carry client_id and may not end anyone's access.
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(part.padEnd(Math.ceil(part.length / 4) * 4, '=')));
    return claims.client_id ? null : data.user.email.toLowerCase();
  },
  async officialRole(token: string) {
    const client = official(token);
    // Asks the official site about the session itself, so a signed-out session is refused.
    const identity = await client.auth.getUser(token);
    if (identity.error || !identity.data.user) return null;
    const {data, error} = await client.rpc('current_official_role');
    if (error) throw new Error('Role unavailable');
    return data;
  },
  async isOfficialMember(token: string, email: string) {
    const {data, error} = await official(token).from('team_members').select('status,user_id').eq('email', email).maybeSingle();
    if (error) throw new Error('Member unavailable');
    return !!data?.user_id && ['active', 'invited'].includes(data.status);
  },
  async listMembers() {
    const {data, error} = await service.rpc('vocalink_portal_members');
    if (error) throw new Error('List unavailable');
    return data;
  },
  async setMember(email: string, status: string) {
    const {data, error} = await service.rpc('vocalink_set_portal_member', {p_email: email, p_status: status});
    if (error) throw new Error('Update unavailable');
    return data;
  },
  async createAccount(email: string) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    // Nobody receives this password. The member signs in with the VOCALINK ACCOUNT of the same address.
    const password = 'aA0!' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const {error} = await service.auth.admin.createUser({email, password, email_confirm: true});
    if (error && error.code !== 'email_exists' && error.code !== 'user_already_exists') throw new Error('Create failed');
  }
}));
