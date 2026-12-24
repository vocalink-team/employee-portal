// Called from the official site's member page, and from its account page when someone withdraws. The caller's official-site session is checked
// with the official site itself, so no secret is shared between the two projects.
const officialOrigin = 'https://www.vocalink-team.com';
const headers = {
  'access-control-allow-origin': officialOrigin,
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'cache-control': 'no-store',
  'vary': 'Origin'
};

export function membersHandler({ officialUser, officialRole, isOfficialMember, listMembers, setMember, createAccount }) {
  const reply = (status, body) => Response.json(body, { status, headers });
  return async request => {
    if (request.headers.get('origin') !== officialOrigin) return reply(403, {code: 'forbidden'});
    if (request.method === 'OPTIONS') return new Response(null, {status: 204, headers});
    if (request.method !== 'POST') return reply(405, {code: 'method'});
    const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
    if (!bearer) return reply(401, {code: 'session'});
    try {
      const body = await request.json().catch(() => null);
      if (body?.action === 'leave') {
        // Anyone may stop their own access, and only their own: the address comes from the session.
        const own = await officialUser(bearer);
        if (!own) return reply(403, {code: 'forbidden'});
        return await setMember(own, 'suspended') === 'owner' ? reply(409, {code: 'owner'}) : reply(200, {status: 'suspended'});
      }
      const role = await officialRole(bearer);
      if (role !== 'admin' && role !== 'super_admin') return reply(403, {code: 'forbidden'});
      if (body?.action === 'list') return reply(200, {members: await listMembers()});
      if (body?.action !== 'set' || typeof body.enabled !== 'boolean') return reply(400, {code: 'action'});
      const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return reply(400, {code: 'email'});

      if (!body.enabled) {
        // Stopping an account that was never on the portal is already done.
        return await setMember(email, 'suspended') === 'owner' ? reply(409, {code: 'owner'}) : reply(200, {status: 'suspended'});
      }
      if (role !== 'super_admin') return reply(403, {code: 'forbidden'});
      if (!await isOfficialMember(bearer, email)) return reply(409, {code: 'not_member'});
      let result = await setMember(email, 'active');
      if (result === 'missing') {
        await createAccount(email);
        result = await setMember(email, 'active');
      }
      if (result === 'owner') return reply(409, {code: 'owner'});
      return result === 'ok' ? reply(200, {status: 'active'}) : reply(502, {code: 'create_failed'});
    } catch {
      return reply(503, {code: 'unavailable'});
    }
  };
}
