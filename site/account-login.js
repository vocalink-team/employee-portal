const byId = id => document.getElementById(id);

// Supabase Auth reports a failed provider sign-in in the query or the hash.
function takeFailure() {
  const url = new URL(location.href);
  const hash = new URLSearchParams(url.hash.slice(1));
  const read = name => url.searchParams.get(name) || hash.get(name);
  if (!read('error')) return '';
  const code = read('error_code');
  const denied = read('error') === 'access_denied' && !code;
  for (const name of ['error', 'error_code', 'error_description']) url.searchParams.delete(name);
  url.hash = '';
  history.replaceState(history.state, '', url.pathname + url.search);
  if (code === 'signup_disabled') return 'このVOCALINK ACCOUNTは従業員ポータルに登録されていません。Ownerに登録を依頼してください。';
  return denied ? 'ログインをキャンセルしました。' : 'VOCALINK ACCOUNTでログインできませんでした。もう一度お試しください。';
}

export function setupAccountLogin(provider, enabled) {
  const failure = takeFailure();
  const button = byId('account-login-button');
  byId('account-login').hidden = !enabled;
  return {
    failure,
    connect(client, report) {
      button.addEventListener('click', async () => {
        if (button.disabled || !enabled) return;
        button.disabled = true;
        report('VOCALINK ACCOUNTに移動します。');
        // The root entry page forwards the query, so announcement links still open.
        const back = new URL('/', location.origin);
        back.search = location.search;
        const {error} = await client.auth.signInWithOAuth({
          provider, options: {redirectTo: back.href, scopes: 'openid email profile'}
        }).catch(error => ({error}));
        if (!error) return;
        report('VOCALINK ACCOUNTに接続できませんでした。時間をおいてお試しください。');
        button.disabled = false;
      });
      // Returning with the browser's Back button restores the disabled button.
      addEventListener('pageshow', () => { button.disabled = false; });
    }
  };
}
