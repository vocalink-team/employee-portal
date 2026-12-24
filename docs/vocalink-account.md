# VOCALINK ACCOUNT の設定手順

VOCALINK ACCOUNTは、公式サイトのSupabaseプロジェクトに置く共通アカウントです。画面は公式サイトの `account.html` で、従業員ポータルは連携先としてログインを受け取ります。

- 誰でも登録できます。ただし、従業員ポータルに入れるのは、公式サイトのメンバー管理画面で最高管理者が許可したメンバーと、ポータルのOwnerが登録したメンバーだけです。
- ポータル側に同じメールアドレスのアカウントがあると、初回ログイン時に自動でひも付きます。ロール・申請履歴・利用停止はポータル側の設定がそのまま使われます。
- 公式サイトの管理画面は同じプロジェクトを使うため、連携設定なしで同じアカウントが使えます。

## 1. 公式サイト側（プロジェクト `qvxoxrzvxyyribqjnpkb`）

上から順に行います。

1. （2026-12-22 適用済み）official-siteの `supabase/sql/vocalink_account_oauth_scope.sql` を適用する。連携先に渡るトークンで契約・財務などの管理データを読めないようにするもので、**OAuth Serverを有効にする前に必須**です。
2. Authentication → Providers → Email で「Confirm email」がオンであることを確認する。オフだと、他人のメールアドレスで登録してポータルのアカウントに入られるおそれがあります。
3. Authentication → Emails → SMTP Settings で自前のメール送信サービスを設定する。Supabase標準のメールは送信先と件数が限られ、一般ユーザーの登録には使えません。
4. Authentication → URL Configuration で、Site URLが `https://www.vocalink-team.com` であることを確認し、Redirect URLsに `https://www.vocalink-team.com/account.html**` を加える。
5. JWT Signing Keysが非対称鍵（ES256またはRS256）であることを確認する。HS256のままではIDトークンを発行できません。
6. official-siteの `account.html` を公開する。
7. Authentication → OAuth Server を有効にし、Authorization Pathを `/account.html` にする。Dynamic client registrationはオフのままにする。
8. OAuth Apps で連携先を追加する。
   - 名前：`従業員ポータル`
   - 種類：Confidential
   - Redirect URI：`https://cmlafkiwveixvrctnnlx.supabase.co/auth/v1/callback`
   - Client IDとClient Secretを控える。Secretはリポジトリやチャットに書かない。
9. Authentication → Providers → Email で新規登録（Allow new users to sign up）をオンにする。

## 2. 従業員ポータル側（プロジェクト `cmlafkiwveixvrctnnlx`）

1. 「Allow new users to sign up」が**オフ**であることを確認する。オンだと、登録されていない人のアカウントがポータル側に作られます。その場合もOwnerが利用可にするまで中には入れません。
2. Authentication → Providers → New Provider → Auto-discovery (OIDC) を選び、次を入力する。
   - Identifier：`custom:vocalink`
   - Issuer URL：`https://qvxoxrzvxyyribqjnpkb.supabase.co/auth/v1`
   - Client ID / Client Secret：上で控えた値
   - Scopes：`openid email profile`
3. Site URLが `https://portal.vocalink-team.com` であることを確認する。
4. `site/portal-config.js` の `accountSignInEnabled` を `true` にして公開する（2026-12-23 切り替え済み）。

## メンバー管理の連携

公式サイトのメンバー管理画面は、ポータル側のEdge Function `vocalink-members` を呼び出して利用可・停止を切り替えます。

- 関数は `db/vocalink_members.sql` の適用後に `supabase/functions/vocalink-members` をデプロイする。呼び出し元のトークンは公式サイトのものなので、`verify_jwt` は**オフ**にする。関数の中で、公式サイトに権限を問い合わせて確認する。
- 使えるようにできるのは最高管理者だけで、停止は管理者もできる。本人がアカウント画面から退会するときは、自分の分だけを停止できる。共有のパスワードや鍵はない。
- 止めるときは、Edge Function `vocalink-members` を削除する。ポータルの利用者と設定はそのまま残る。

## 3. 公開前の確認

- [ ] 新規登録 → 確認メール → ログイン → 表示名の変更ができる。
- [ ] ポータルのメンバーが同じメールアドレスのVOCALINK ACCOUNTでログインでき、ロールと申請履歴が元のまま表示される。
- [ ] ポータル未登録のアカウントは「登録されていません」と表示され、入れない。
- [ ] ポータルで利用停止にしたメンバーは入れない。
- [ ] 一般のアカウントで公式サイトの管理画面を開いても、データが表示されない。
- [ ] 利用規約とプライバシーポリシーに、アカウント登録と退会についての記載がある。

## 止めるとき

`accountSignInEnabled` を `false` にして公開します。これまでのポータルのパスワードでのログインは、そのまま使えます。
