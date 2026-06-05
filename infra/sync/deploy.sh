#!/usr/bin/env bash
set -euo pipefail

REGION="${AWS_REGION:-$(aws configure get region)}"
REGION="${REGION:-ap-south-1}"
ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"

PROJECT="nhai-faceguard"
BUCKET="${SYNC_BUCKET:-${PROJECT}-attendance-${ACCOUNT_ID}-${REGION}}"
ROLE_NAME="${PROJECT}-sync-lambda-role"
POLICY_NAME="${PROJECT}-sync-s3-policy"
FUNCTION_NAME="${PROJECT}-sync"
API_NAME="${PROJECT}-sync-api"
TOKEN_FILE=".env.sync.local"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK_DIR="${ROOT_DIR}/infra/sync/.build"
ZIP_FILE="${WORK_DIR}/sync_lambda.zip"

mkdir -p "${WORK_DIR}"

if [[ -f "${ROOT_DIR}/${TOKEN_FILE}" ]]; then
  # shellcheck disable=SC1090
  source "${ROOT_DIR}/${TOKEN_FILE}"
fi

SYNC_BEARER_TOKEN="${SYNC_BEARER_TOKEN:-$(openssl rand -hex 24)}"

echo "Deploying ${PROJECT} sync backend to account ${ACCOUNT_ID}, region ${REGION}"

if ! aws s3api head-bucket --bucket "${BUCKET}" >/dev/null 2>&1; then
  if [[ "${REGION}" == "us-east-1" ]]; then
    aws s3api create-bucket --bucket "${BUCKET}" >/dev/null
  else
    aws s3api create-bucket \
      --bucket "${BUCKET}" \
      --region "${REGION}" \
      --create-bucket-configuration "LocationConstraint=${REGION}" >/dev/null
  fi
fi

aws s3api put-public-access-block \
  --bucket "${BUCKET}" \
  --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true >/dev/null

aws s3api put-bucket-encryption \
  --bucket "${BUCKET}" \
  --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}' >/dev/null

TRUST_FILE="${WORK_DIR}/trust-policy.json"
cat > "${TRUST_FILE}" <<'JSON'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": { "Service": "lambda.amazonaws.com" },
      "Action": "sts:AssumeRole"
    }
  ]
}
JSON

if ! aws iam get-role --role-name "${ROLE_NAME}" >/dev/null 2>&1; then
  aws iam create-role \
    --role-name "${ROLE_NAME}" \
    --assume-role-policy-document "file://${TRUST_FILE}" >/dev/null
fi

ROLE_ARN="$(aws iam get-role --role-name "${ROLE_NAME}" --query 'Role.Arn' --output text)"

POLICY_FILE="${WORK_DIR}/role-policy.json"
cat > "${POLICY_FILE}" <<JSON
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject"],
      "Resource": "arn:aws:s3:::${BUCKET}/*"
    },
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "*"
    }
  ]
}
JSON

aws iam put-role-policy \
  --role-name "${ROLE_NAME}" \
  --policy-name "${POLICY_NAME}" \
  --policy-document "file://${POLICY_FILE}" >/dev/null

cp "${ROOT_DIR}/infra/sync/lambda_function.py" "${WORK_DIR}/lambda_function.py"
(cd "${WORK_DIR}" && zip -q -r "${ZIP_FILE}" lambda_function.py)

if aws lambda get-function --function-name "${FUNCTION_NAME}" --region "${REGION}" >/dev/null 2>&1; then
  aws lambda update-function-code \
    --function-name "${FUNCTION_NAME}" \
    --zip-file "fileb://${ZIP_FILE}" \
    --region "${REGION}" >/dev/null
  aws lambda wait function-updated \
    --function-name "${FUNCTION_NAME}" \
    --region "${REGION}"
else
  # IAM role propagation is eventually consistent.
  sleep 10
  aws lambda create-function \
    --function-name "${FUNCTION_NAME}" \
    --runtime python3.12 \
    --handler lambda_function.handler \
    --role "${ROLE_ARN}" \
    --zip-file "fileb://${ZIP_FILE}" \
    --timeout 10 \
    --memory-size 128 \
    --region "${REGION}" >/dev/null
  aws lambda wait function-active \
    --function-name "${FUNCTION_NAME}" \
    --region "${REGION}"
fi

aws lambda update-function-configuration \
  --function-name "${FUNCTION_NAME}" \
  --environment "Variables={SYNC_BUCKET=${BUCKET},SYNC_BEARER_TOKEN=${SYNC_BEARER_TOKEN}}" \
  --region "${REGION}" >/dev/null
aws lambda wait function-updated \
  --function-name "${FUNCTION_NAME}" \
  --region "${REGION}"

FUNCTION_ARN="$(aws lambda get-function --function-name "${FUNCTION_NAME}" --region "${REGION}" --query 'Configuration.FunctionArn' --output text)"

API_ID="$(aws apigatewayv2 get-apis --region "${REGION}" --query "Items[?Name=='${API_NAME}'].ApiId | [0]" --output text)"
if [[ "${API_ID}" == "None" || -z "${API_ID}" ]]; then
  API_ID="$(aws apigatewayv2 create-api \
    --name "${API_NAME}" \
    --protocol-type HTTP \
    --cors-configuration 'AllowOrigins=["*"],AllowMethods=["OPTIONS","POST"],AllowHeaders=["content-type","authorization"]' \
    --region "${REGION}" \
    --query 'ApiId' \
    --output text)"
fi

INTEGRATION_ID="$(aws apigatewayv2 get-integrations --api-id "${API_ID}" --region "${REGION}" --query 'Items[0].IntegrationId' --output text)"
if [[ "${INTEGRATION_ID}" == "None" || -z "${INTEGRATION_ID}" ]]; then
  INTEGRATION_ID="$(aws apigatewayv2 create-integration \
    --api-id "${API_ID}" \
    --integration-type AWS_PROXY \
    --integration-uri "${FUNCTION_ARN}" \
    --payload-format-version "2.0" \
    --region "${REGION}" \
    --query 'IntegrationId' \
    --output text)"
fi

ROUTE_EXISTS="$(aws apigatewayv2 get-routes --api-id "${API_ID}" --region "${REGION}" --query "Items[?RouteKey=='POST /sync'].RouteId | [0]" --output text)"
if [[ "${ROUTE_EXISTS}" == "None" || -z "${ROUTE_EXISTS}" ]]; then
  aws apigatewayv2 create-route \
    --api-id "${API_ID}" \
    --route-key "POST /sync" \
    --target "integrations/${INTEGRATION_ID}" \
    --region "${REGION}" >/dev/null
fi

STAGE_EXISTS="$(aws apigatewayv2 get-stages --api-id "${API_ID}" --region "${REGION}" --query "Items[?StageName=='\$default'].StageName | [0]" --output text)"
if [[ "${STAGE_EXISTS}" == "None" || -z "${STAGE_EXISTS}" ]]; then
  aws apigatewayv2 create-stage \
    --api-id "${API_ID}" \
    --stage-name '$default' \
    --auto-deploy \
    --region "${REGION}" >/dev/null
fi

aws lambda add-permission \
  --function-name "${FUNCTION_NAME}" \
  --statement-id "${PROJECT}-api-invoke" \
  --action lambda:InvokeFunction \
  --principal apigateway.amazonaws.com \
  --source-arn "arn:aws:execute-api:${REGION}:${ACCOUNT_ID}:${API_ID}/*/*/sync" \
  --region "${REGION}" >/dev/null 2>&1 || true

ENDPOINT="https://${API_ID}.execute-api.${REGION}.amazonaws.com/sync"

cat > "${ROOT_DIR}/${TOKEN_FILE}" <<EOF
AWS_REGION=${REGION}
AWS_S3_BUCKET=${BUCKET}
SYNC_UPLOAD_ENDPOINT=${ENDPOINT}
SYNC_BEARER_TOKEN=${SYNC_BEARER_TOKEN}
EOF

echo "SYNC_UPLOAD_ENDPOINT=${ENDPOINT}"
echo "AWS_S3_BUCKET=${BUCKET}"
echo "Wrote ${TOKEN_FILE}"
