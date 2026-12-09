# Sourced by infra/mail-gateway/setup.sh and infra/server/lock-parameter-reads.sh.
#
# "Can role R do action A on resource X?" answered from the role's OWN policies (inline + attached), one
# action and one resource per question.
#
# Why not `simulate-principal-policy`, which the setup script used until 2026-12-08: run from this member
# account it cannot read the Organization's service control policies, and reports EVERY parameter read as
# `explicitDeny` with `AllowedByOrganizations: false` — including the gateway's own settings, which the real
# gateway reads (invoked 2026-12-08, `cycle_skipped: disabled` after loading them). A check that says "denied"
# to everything proves nothing: it reported both app servers "denied every gateway action" while their
# `AmazonSSMManagedInstanceCore` let them read every parameter in the account. And with several resources
# in one call it reports a placeholder resource name, so a per-resource match never fired.
#
# What this does not see: the Organization's policies and resource policies. Those can only narrow what is
# allowed here, so "allowed" is an upper bound (the right question for "can it leak?"), and "denied" is real.
role_policy_docs() { # <role> → one compact JSON policy document per line
  local r=$1 p a v
  for p in $(aws iam list-role-policies --role-name "$r" --query 'PolicyNames[]' --output text); do
    aws iam get-role-policy --role-name "$r" --policy-name "$p" --query PolicyDocument --output json | jq -c .
  done
  for a in $(aws iam list-attached-role-policies --role-name "$r" --query 'AttachedPolicies[].PolicyArn' --output text); do
    v=$(aws iam get-policy --policy-arn "$a" --query Policy.DefaultVersionId --output text)
    aws iam get-policy-version --policy-arn "$a" --version-id "$v" --query PolicyVersion.Document --output json | jq -c .
  done
}
role_can() { # <role> <action> <resource-arn> → allowed | implicitDeny | explicitDeny | error
  local docs=() l
  while IFS= read -r l; do [ -n "$l" ] && docs+=("$l"); done < <(role_policy_docs "$1")
  [ ${#docs[@]} -gt 0 ] || { echo implicitDeny; return; }
  aws iam simulate-custom-policy --policy-input-list "${docs[@]}" --action-names "$2" --resource-arns "$3" \
    --query 'EvaluationResults[0].EvalDecision' --output text 2>/dev/null || echo error
}
