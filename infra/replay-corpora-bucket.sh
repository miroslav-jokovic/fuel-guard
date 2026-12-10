#!/bin/bash
# The private store for replay corpora built from production text (BROKER-MAIL-WORKER-PLAN BMW-0, Q-BMW8 ruled (b)
# by the owner on 2026-12-10). The repository is public. A corpus of brokers' own words (names, phones, addresses in
# free text) cannot be pseudonymised with certainty, so it lives here and never in git.
#
# OWNER-RUN (an account write; auto mode refuses AWS writes):
#   AWS_PROFILE=silvicom infra/replay-corpora-bucket.sh
# Idempotent: re-running changes nothing. It prints the bucket name that `orc:broker-mail-corpus push|pull --bucket`
# takes.
#
# What it sets, and why:
# - Name `silvicom-replay-corpora-<account id>`: bucket names are global, the account id makes it ours.
# - us-west-2: the SCP allows only us-west-2 and us-east-2, and everything else of ours is in us-west-2.
# - Block Public Access, all four switches; Object Ownership BucketOwnerEnforced (no ACLs at all).
# - Default encryption SSE-S3 with a bucket key. Not KMS: one person reads it with the account's own credentials,
#   and a customer key adds a monthly cost and a second policy to get wrong for no reader it would stop.
# - Versioning: an export that overwrites the labelled corpus can be undone. Old versions expire after 30 days.
# - A bucket policy refusing any request that is not over TLS.
set -euo pipefail

REGION=us-west-2
export AWS_PAGER=""
ACCOUNT=$(aws sts get-caller-identity --query Account --output text --region "$REGION")
if [ "$ACCOUNT" != "891568748437" ]; then
  echo "refusing: credentials are for account $ACCOUNT, not silvicom's 891568748437 (set AWS_PROFILE=silvicom)" >&2
  exit 1
fi
BUCKET="silvicom-replay-corpora-$ACCOUNT"

if aws s3api head-bucket --bucket "$BUCKET" --region "$REGION" 2>/dev/null; then
  echo "bucket $BUCKET exists; re-applying its settings"
else
  aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
    --create-bucket-configuration LocationConstraint="$REGION" \
    --object-ownership BucketOwnerEnforced >/dev/null
  echo "created $BUCKET"
fi

aws s3api put-public-access-block --bucket "$BUCKET" --region "$REGION" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-encryption --bucket "$BUCKET" --region "$REGION" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"},"BucketKeyEnabled":true}]}'
aws s3api put-bucket-versioning --bucket "$BUCKET" --region "$REGION" --versioning-configuration Status=Enabled
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" --region "$REGION" --lifecycle-configuration \
  '{"Rules":[{"ID":"old-versions-30-days","Status":"Enabled","Filter":{},"NoncurrentVersionExpiration":{"NoncurrentDays":30},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}}]}'
aws s3api put-bucket-policy --bucket "$BUCKET" --region "$REGION" --policy "$(cat <<EOF
{"Version":"2012-10-17","Statement":[{"Sid":"TlsOnly","Effect":"Deny","Principal":"*","Action":"s3:*",
"Resource":["arn:aws:s3:::$BUCKET","arn:aws:s3:::$BUCKET/*"],"Condition":{"Bool":{"aws:SecureTransport":"false"}}}]}
EOF
)"

echo "ready: $BUCKET (us-west-2, private, encrypted, versioned)"
