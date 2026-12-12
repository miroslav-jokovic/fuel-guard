# Silvicom 360 Mail Gateway — the Exchange Online part (for Simo). Untracked: holds tenant ids.
#
# Miki has ALREADY created the two app registrations from his account (no secret, no certificate,
# no API permission, no consent; one federated credential each). This script does only what needs
# an Exchange admin. Read it, then run it in PowerShell 7 with the ExchangeOnlineManagement module:
#
#   Install-Module ExchangeOnlineManagement -Scope CurrentUser   # once, if not installed
#   ./MAIL-GATEWAY-SIMO-EXCHANGE.ps1
#
# It is safe to run twice: each step looks first and skips what exists. It never touches the
# "FuelGuard EFS Ingest" app, its group, or any existing role assignment. It never grants
# Mail.Send, Mail.ReadWrite or Mail.Read — only Mail.ReadBasic (sender, recipients, time,
# subject; no message body can be read). Send Miki everything it prints after "=== SEND TO MIKI".

$ErrorActionPreference = 'Stop'
$Domain = 'silvicominc.com'

$Apps = @(
  @{ Env = 'production'; Name = 'Silvicom 360 Mail Gateway';           AppId = 'f1ce4dba-e8de-4de9-ac3a-78f96d958d83'; SpObjectId = '7e37bcfd-1b7c-4631-95ff-8cbdaac25e49'; Group = 'silvicom360-mailgw-dispatchers'; Scope = 'mailgw-dispatchers' },
  @{ Env = 'staging';    Name = 'Silvicom 360 Mail Gateway (staging)'; AppId = '36e6ab8c-c270-4566-aa36-a596f7a80f0d'; SpObjectId = '0f2f4b25-9b64-400e-b7a5-d50f00179ac5'; Group = 'silvicom360-mailgw-staging';     Scope = 'mailgw-staging' }
)
# The dispatchers whose mail is read (14; owner 2026-11-24: jake out; miro's address follows the login pattern and is checked below).
$Dispatchers = @('chris','pete','robert','steve','teo','vinnie','vladi','aneta','arturk','ivok','kane','koni','miro','roman') | ForEach-Object { "$_@$Domain" }
$TestMailboxes = @("mailgw-test-1@$Domain", "mailgw-test-2@$Domain")
$Canary = "mail-canary@$Domain"
$Miki = "miki@$Domain"

Connect-ExchangeOnline -ShowBanner:$false

# 1. Mailboxes: two shared test mailboxes (Miki plays the dispatcher in them) and the canary,
#    which must stay OUTSIDE every gateway group — the gateway checks daily that it is refused.
$missing = $Dispatchers | Where-Object { -not (Get-Mailbox -Identity $_ -ErrorAction SilentlyContinue) }
if ($missing) { throw "STOP: these dispatcher addresses are not mailboxes - send them to Miki: $($missing -join ', ')" }

foreach ($m in $TestMailboxes + $Canary) {
  if (-not (Get-Mailbox -Identity $m -ErrorAction SilentlyContinue)) {
    $alias = $m.Split('@')[0]
    New-Mailbox -Shared -Name $alias -DisplayName $alias -PrimarySmtpAddress $m | Out-Null
    Write-Host "created shared mailbox $m"
  } else { Write-Host "mailbox $m exists" }
}
foreach ($m in $TestMailboxes) {
  Add-MailboxPermission -Identity $m -User $Miki -AccessRights FullAccess -InheritanceType All -AutoMapping $true -ErrorAction SilentlyContinue | Out-Null
  Add-RecipientPermission -Identity $m -Trustee $Miki -AccessRights SendAs -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
}
Write-Host "Miki has Full Access + Send As on both test mailboxes"

# 2. The two scope groups (mail-enabled security groups, hidden from the address list).
$Members = @{ 'silvicom360-mailgw-dispatchers' = $Dispatchers; 'silvicom360-mailgw-staging' = $TestMailboxes }
foreach ($a in $Apps) {
  if (-not (Get-DistributionGroup -Identity $a.Group -ErrorAction SilentlyContinue)) {
    New-DistributionGroup -Name $a.Group -Type Security -PrimarySmtpAddress "$($a.Group)@$Domain" | Out-Null
    Write-Host "created group $($a.Group)"
  } else { Write-Host "group $($a.Group) exists" }
  Set-DistributionGroup -Identity $a.Group -HiddenFromAddressListsEnabled $true -BypassSecurityGroupManagerCheck
  foreach ($m in $Members[$a.Group]) {
    Add-DistributionGroupMember -Identity $a.Group -Member $m -BypassSecurityGroupManagerCheck -ErrorAction SilentlyContinue
  }
  if ((Get-DistributionGroupMember -Identity $a.Group | Where-Object PrimarySmtpAddress -eq $Canary)) {
    throw "STOP: the canary is a member of $($a.Group) — remove it"
  }
}

# 3. Scopes, service principals, and the envelope-only role. Nothing here is tenant-wide.
foreach ($a in $Apps) {
  $dn = (Get-DistributionGroup -Identity $a.Group).DistinguishedName
  if (-not (Get-ManagementScope -Identity $a.Scope -ErrorAction SilentlyContinue)) {
    New-ManagementScope -Name $a.Scope -RecipientRestrictionFilter "MemberOfGroup -eq '$dn'" | Out-Null
    Write-Host "created scope $($a.Scope)"
  } else { Write-Host "scope $($a.Scope) exists" }
  if (-not (Get-ServicePrincipal -Identity $a.AppId -ErrorAction SilentlyContinue)) {
    New-ServicePrincipal -AppId $a.AppId -ObjectId $a.SpObjectId -DisplayName $a.Name | Out-Null
    Write-Host "registered service principal for $($a.Env)"
  }
  $have = Get-ManagementRoleAssignment -RoleAssignee $a.AppId -ErrorAction SilentlyContinue
  if (-not ($have | Where-Object { $_.Role -eq 'Application Mail.ReadBasic' -and $_.CustomResourceScope -eq $a.Scope })) {
    New-ManagementRoleAssignment -App $a.AppId -Role 'Application Mail.ReadBasic' -CustomResourceScope $a.Scope | Out-Null
    Write-Host "$($a.Env): Application Mail.ReadBasic on scope $($a.Scope)"
  }
  $other = Get-ManagementRoleAssignment -RoleAssignee $a.AppId | Where-Object { $_.Role -ne 'Application Mail.ReadBasic' -or $_.CustomResourceScope -ne $a.Scope }
  if ($other) { throw "STOP: $($a.Env) app has another role assignment: $($other.Name -join ', ')" }
}

# 4. Facts for one open question (B-6): where else can broker mail land? Addresses + permissions only.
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

# 5. The test. Role changes can take up to two hours to show here; if InScope looks wrong, wait and
#    run only these lines again.
Write-Host "`n=== SEND TO MIKI (with shared-mailboxes.csv and lists.csv) ==="
foreach ($t in @(
  @{ App = $Apps[1]; Mailbox = $TestMailboxes[0]; Expect = 'True'  },
  @{ App = $Apps[1]; Mailbox = $Canary;           Expect = 'False' },
  @{ App = $Apps[0]; Mailbox = $Canary;           Expect = 'False' },
  @{ App = $Apps[0]; Mailbox = $Dispatchers[0];   Expect = 'True'  })) {
  $r = Test-ServicePrincipalAuthorization -Identity $t.App.AppId -Resource $t.Mailbox | Select-Object -First 1
  "{0,-10} {1,-34} InScope={2} (expected {3})" -f $t.App.Env, $t.Mailbox, $r.InScope, $t.Expect
}
Disconnect-ExchangeOnline -Confirm:$false

# 6. Two things by hand, please (2 minutes):
#    a) Entra → App registrations → each of the two "Silvicom 360 Mail Gateway" apps → Owners:
#       add yourself, then REMOVE miki@. (An app owner could add a secret; only the admin should be one.)
#    b) Conditional Access: the location policy from the EFS Ingest runbook must target ONLY
#       "FuelGuard EFS Ingest" — not "all workload identities" and not these two apps (they run on
#       AWS Lambda, which has no fixed address). Tell Miki which apps it targets.
