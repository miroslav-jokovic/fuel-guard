# Mail gateway — the one list for Simo (P0)

**NOT FOR THE REPOSITORY.** This file names mailboxes and, once filled in, the registration ids. It
stays untracked in the owner's checkout. Build plan: `docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md`
(on main). Separate from, and runs alongside, Simo's runbook for the existing registration (badge 1).

---

## Before this goes to Simo — the owner, three steps (≈ 10 minutes)

1. `! AWS_PROFILE=silvicom bash ~/Projects/FG-mail-gateway/infra/mail-gateway/setup.sh staging`, then the same with `production`.
   Each prints three lines, **Issuer / Subject identifier / Audience**. ✔ staging run 2026-11-24; the
   Issuer is already in §3 (the same for both).
2. ✔ 2026-11-24: 9 linked dispatchers IN; two (alex@, safety@) await the owner's yes/no in §2.
   9 McLeod logins are not linked to a 360 user and so are not covered: aneta, arturk, ivok, jake,
   kane, koni, miro, roman, romann (lmeadm/loadmaster are system). Link any real dispatcher first.
   The query, to re-run after linking (read-only, production):
   `! supabase db query --linked -f /tmp/mailgw-mailboxes.sql` with the SQL at the end of this file.
   Copy the rows whose verdict is `IN` into §2. Look at the others too: a dispatcher marked
   `email not on a company domain` or `not linked` will get no broker mail feature until fixed in 360.
3. ✔ 2026-11-24 the owner has told them. Tell the dispatchers 360 will read the sender, recipients, time and subject of their mail for a
   week (plan A9). The week does not start until they have been told.

Then send Simo everything from "Hi Simo" down.

---

Hi Simo,

This is the complete list for the broker-mail reader. It is separate from the runbook for the existing
"FuelGuard EFS Ingest" app and does not change that app. Nothing here needs a licence or costs money.

**What it is:** a small program on AWS reads the dispatchers' mailboxes. It sees only sender,
recipients, time and subject for the first three days; never sends mail, never moves or deletes
anything. It signs in **without any secret or certificate**: AWS proves who it is to Entra
("workload identity federation"). So these two new apps must **never** get a client secret, a
certificate, or an admin-consented Graph permission. All mailbox access comes from Exchange role
assignments limited to one group.

### 1. Two new app registrations

Entra admin center → App registrations → New registration, twice:

| | Production | Staging |
|---|---|---|
| Name | `Silvicom 360 Mail Gateway` | `Silvicom 360 Mail Gateway (staging)` |
| Account types | This organization only (single tenant) | same |
| Redirect URI | none | none |

On **each** of the two:
- **API permissions:** remove the default `User.Read`. Add nothing. Do **not** press "Grant admin consent".
- **Certificates & secrets:** no client secret, no certificate. Only the federated credential in §3.
- **Owners:** you only. (An app owner can add a secret, so keep that list to the admin.)
- If your licences allow an app management policy that blocks password credentials on these two
  apps, turn it on. If it needs a paid licence, skip this.

### 2. Two mail-enabled security groups (the scope)

| Group | Members |
|---|---|
| `silvicom360-mailgw-dispatchers` | the dispatcher mailboxes below — nobody else |
| `silvicom360-mailgw-staging` | the two test mailboxes from §4 — nobody else |

Dispatcher mailboxes (production):

```
chris@silvicominc.com
pete@silvicominc.com
robert@silvicominc.com
steve@silvicominc.com
teo@silvicominc.com
vinnie@silvicominc.com
vladi@silvicominc.com
```

<!-- OWNER, before sending: the nine below answer brokers (owner, 2026-11-24) but are not yet linked
to a 360 user. Fill in each address from the member query, link each in 360, then delete this comment.
alex@ and safety@ are OUT by the owner's ruling, though linked as McLeod dispatchers. -->
```
<aneta>    (McLeod login "aneta", Aneta Maslenkova)
<artur>    (McLeod login "arturk", Arture Krianha)
<ivo>      (McLeod login "ivok")
<jake>     (McLeod login "jake")
<kane>     (McLeod login "kane")
<koni>     (McLeod login "koni")
<miro>     (McLeod login "miro")
<roman>    (McLeod logins "roman" and "romann": one person? then one mailbox)
```

Hide both groups from the address list. Both must stay separate from the existing
`silvicom360-mail-access` group (badge 1). Please don't add anyone to the dispatcher group yourself
later. 360 compares the group with its own list every day and will tell us when someone has to be added
or removed.

### 3. Federated credential (no secret)

On each app → Certificates & secrets → **Federated credentials** → Add credential → scenario
**"Other issuer"**:

| Field | Production app | Staging app |
|---|---|---|
| Issuer | `https://a14a335c-4f80-4f8f-9dd1-dd5a24d30c89.tokens.sts.global.api.aws` | `https://a14a335c-4f80-4f8f-9dd1-dd5a24d30c89.tokens.sts.global.api.aws` (the same) |
| Type | Explicit subject identifier | same |
| Value (subject) | `arn:aws:iam::891568748437:role/silvicom-mailgw-production` | `arn:aws:iam::891568748437:role/silvicom-mailgw-staging` |
| Audience | `api://AzureADTokenExchange` (the default) | same |
| Name | `aws-mailgw-production` | `aws-mailgw-staging` |

Please copy these values exactly. Entra gives no error for a wrong character: the sign-in just fails.

### 4. Mailboxes

- **Two shared test mailboxes** (no licence): `mailgw-test-1@silvicominc.com`, `mailgw-test-2@silvicominc.com`.
  Give **miki@** Full Access and Send As on both. He will play the dispatcher in them.
- **Canary**: the `mail-canary@` mailbox from your badge-1 runbook. It must be in **neither** new group
  (and not in `silvicom360-mail-access`). If it does not exist yet, create it as a shared mailbox.
  Every day the gateway tries to open it, and must be refused. If it ever opens, the gateway switches
  itself off.

### 5. Exchange Online PowerShell — scopes, roles, test

```powershell
Connect-ExchangeOnline

# Scopes: one per group.
$p = Get-DistributionGroup silvicom360-mailgw-dispatchers
New-ManagementScope -Name "mailgw-dispatchers" -RecipientRestrictionFilter "MemberOfGroup -eq '$($p.DistinguishedName)'"
$s = Get-DistributionGroup silvicom360-mailgw-staging
New-ManagementScope -Name "mailgw-staging" -RecipientRestrictionFilter "MemberOfGroup -eq '$($s.DistinguishedName)'"

# Service principals. ObjectId = Entra -> ENTERPRISE applications -> the app -> Object ID
# (NOT the Object ID on the App registration page; the two differ).
New-ServicePrincipal -AppId <prod client id>    -ObjectId <prod enterprise-app object id>    -DisplayName "Silvicom 360 Mail Gateway"
New-ServicePrincipal -AppId <staging client id> -ObjectId <staging enterprise-app object id> -DisplayName "Silvicom 360 Mail Gateway (staging)"

# Envelope-only reading (no body can be read with this role).
New-ManagementRoleAssignment -App <prod client id>    -Role "Application Mail.ReadBasic" -CustomResourceScope "mailgw-dispatchers"
New-ManagementRoleAssignment -App <staging client id> -Role "Application Mail.ReadBasic" -CustomResourceScope "mailgw-staging"

# Test: InScope must be True for the test mailbox and False for the canary.
Test-ServicePrincipalAuthorization -Identity <staging client id> -Resource mailgw-test-1@silvicominc.com | ft RoleName,GrantedPermissions,InScope
Test-ServicePrincipalAuthorization -Identity <staging client id> -Resource mail-canary@silvicominc.com   | ft RoleName,GrantedPermissions,InScope
Test-ServicePrincipalAuthorization -Identity <prod client id>    -Resource mail-canary@silvicominc.com   | ft RoleName,GrantedPermissions,InScope
```

Microsoft says role changes can take up to two hours to work. That is fine, we wait.

### 6. Shared mailboxes and lists (the facts for one open question)

We need to know if broker mail can arrive somewhere other than a dispatcher's own mailbox. Please run
this and send us the two files. They only list addresses and permissions, no mail.

```powershell
Get-Mailbox -RecipientTypeDetails SharedMailbox -ResultSize Unlimited | ForEach-Object {
  $m = $_
  [pscustomobject]@{
    Mailbox          = $m.PrimarySmtpAddress
    FullAccess       = (Get-MailboxPermission $m.Identity | Where-Object { $_.AccessRights -contains 'FullAccess' -and -not $_.IsInherited } | ForEach-Object User) -join ';'
    SendAs           = (Get-RecipientPermission $m.Identity | Where-Object { $_.AccessRights -contains 'SendAs' } | ForEach-Object Trustee) -join ';'
    SendOnBehalf     = ($m.GrantSendOnBehalfTo -join ';')
    SentAsCopyKept   = $m.MessageCopyForSentAsEnabled
    OnBehalfCopyKept = $m.MessageCopyForSendOnBehalfEnabled
  } } | Export-Csv shared-mailboxes.csv -NoTypeInformation

$lists = @()
Get-DistributionGroup -ResultSize Unlimited | ForEach-Object { $g = $_
  Get-DistributionGroupMember $g.Identity -ResultSize Unlimited | ForEach-Object { $lists += [pscustomobject]@{ List = $g.PrimarySmtpAddress; Kind = 'distribution'; Member = $_.PrimarySmtpAddress } } }
Get-UnifiedGroup -ResultSize Unlimited | ForEach-Object { $g = $_
  Get-UnifiedGroupLinks $g.Identity -LinkType Members -ResultSize Unlimited | ForEach-Object { $lists += [pscustomobject]@{ List = $g.PrimarySmtpAddress; Kind = 'microsoft365'; Member = $_.PrimarySmtpAddress } } }
$lists | Export-Csv lists.csv -NoTypeInformation
```

### 7. Conditional Access: please check one thing

Your badge-1 runbook adds a location rule (only our two server addresses). That rule must name
**only** the existing "FuelGuard EFS Ingest" app. It must not cover "all workload identities" or these
two new apps: the gateway runs on AWS Lambda, which has no fixed address, and the rule would block it.
Please confirm which apps the policy targets.

### 8. Later changes, known now (please don't do these yet)

We will ask for each one by name when its time comes. There will be nothing else.

| When | Change |
|---|---|
| Day 4 of the measuring week (we send the date) | On **both** apps: `Remove-ManagementRoleAssignment` the "Application Mail.ReadBasic" assignment, and `New-ManagementRoleAssignment … -Role "Application Mail.Read"` with the same scope. |
| Staging, after the first test passes (days before the week) | Same swap on the **staging** app only, so we can test body reading on the test mailboxes. |
| Draft replies phase (months away, its own approval) | `Application Mail.ReadWrite` on the same scope, so 360 can place a draft in the dispatcher's Outlook. Still never Mail.Send. |
| Someone joins or leaves dispatch | 360 tells us. You add or remove that one mailbox in `silvicom360-mailgw-dispatchers`. |

### 9. Please send back (privately to Miki, not to a shared channel)

1. Directory (tenant) ID
2. Production app: Application (client) ID **and** its Enterprise-application Object ID
3. Staging app: the same two
4. The output of the three `Test-ServicePrincipalAuthorization` lines
5. The two test mailbox addresses and the canary address, as created
6. `shared-mailboxes.csv` and `lists.csv` (§6)
7. Which apps the Conditional Access location policy targets (§7)

Thank you!

---

## After Simo answers — the owner

```bash
! MAILGW_TENANT_ID=… MAILGW_CLIENT_ID=<staging client id> MAILGW_CANARY_MAILBOX=mail-canary@silvicominc.com \
    AWS_PROFILE=silvicom bash ~/Projects/FG-mail-gateway/infra/mail-gateway/setup.sh staging
! MAILGW_PROJECT_REF=<staging project ref> AWS_PROFILE=silvicom bash ~/Projects/FG-mail-gateway/infra/mail-gateway/db-login.sh staging probe
#   (send one message from any outside address to mailgw-test-1@ first, so the body check has a message)
! AWS_PROFILE=silvicom bash ~/Projects/FG-mail-gateway/infra/mail-gateway/prove.sh staging mailgw-test-1@silvicominc.com
! MAILGW_PROJECT_REF=<staging project ref> AWS_PROFILE=silvicom bash ~/Projects/FG-mail-gateway/infra/mail-gateway/db-login.sh staging probe-drop
```

Paste the outputs back into the chat. They contain verdicts and codes only. The same for production
with the production client id (`prove.sh production` with any dispatcher mailbox; the body check must
pass under Mail.ReadBasic, which means the body was refused).

## The dispatcher-list SQL (step 2; read-only)

Save as `/tmp/mailgw-mailboxes.sql`. It is the same rule the gateway's database function will use
(D-BMR5). After PR-a that function is the only copy; this file is for the first group only.

```sql
-- Mail domains are given here, not read from organizations.allowed_domains: that column is the
-- INVITE allowlist, and empty there means "no restriction" (emailDomain.ts) — it is not a list of
-- our mailbox domains (found 2026-11-24; plan F12 corrected).
with mail_domains(d) as (values ('silvicominc.com')),
d as (
  select t.org_id, t.external_id, lower(u.email) as email,
         coalesce(nullif(p.full_name, ''), t.display_name, '') as name,
         case when t.is_system then 'system'
              when t.user_id is null then 'not linked'
              when not t.is_active then 'inactive in McLeod'
              when m.user_id is null then 'no membership'
              when m.suspended_at is not null then 'suspended'
              when split_part(lower(u.email), '@', 2) not in (select d from mail_domains) then 'email not on a mail domain'
              else 'IN' end as verdict
  from public.tms_dispatchers t
  left join auth.users u on u.id = t.user_id
  left join public.memberships m on m.user_id = t.user_id and m.org_id = t.org_id
  left join public.user_profiles p on p.user_id = t.user_id)
select verdict, name, email, string_agg(external_id, ', ' order by external_id) as mcleod_logins,
       left(org_id::text, 8) as org,
       (select allowed_domains from public.organizations o where o.id = d.org_id) as invite_allowlist
from d group by verdict, name, email, org_id order by verdict, name;
```
