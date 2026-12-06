# Silvicom 360 Mail Gateway: setup list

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

Nine more dispatchers will join this group once they have 360 accounts. I will send you those
addresses in one message when they are ready (see §8, "Someone joins or leaves dispatch").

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
