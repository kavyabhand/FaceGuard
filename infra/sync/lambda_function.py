import base64
import json
import os
import re
from datetime import datetime, timezone

import boto3


s3 = boto3.client("s3")
KEY_PATTERN = re.compile(r"^(attendance|enrollments)/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.json$")


def response(status_code, body):
    return {
        "statusCode": status_code,
        "headers": {
            "content-type": "application/json",
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "content-type,authorization",
            "access-control-allow-methods": "OPTIONS,POST",
        },
        "body": json.dumps(body),
    }


def handler(event, _context):
    if event.get("requestContext", {}).get("http", {}).get("method") == "OPTIONS":
        return response(204, {})

    expected_token = os.environ.get("SYNC_BEARER_TOKEN", "")
    if not expected_token:
        return response(500, {"ok": False, "error": "sync_token_not_configured"})

    headers = {str(k).lower(): v for k, v in (event.get("headers") or {}).items()}
    auth = headers.get("authorization", "")
    if auth != f"Bearer {expected_token}":
        return response(401, {"ok": False, "error": "unauthorized"})

    raw_body = event.get("body") or "{}"
    if event.get("isBase64Encoded"):
        raw_body = base64.b64decode(raw_body).decode("utf-8")

    try:
        body = json.loads(raw_body)
    except json.JSONDecodeError:
        return response(400, {"ok": False, "error": "invalid_json"})

    key = body.get("key")
    payload = body.get("payload")
    if not isinstance(key, str) or not KEY_PATTERN.match(key):
        return response(400, {"ok": False, "error": "invalid_key"})
    if payload is None:
        return response(400, {"ok": False, "error": "missing_payload"})

    envelope = {
        "receivedAt": datetime.now(timezone.utc).isoformat(),
        "source": "nhai-faceguard-demo",
        "payload": payload,
    }

    s3.put_object(
        Bucket=os.environ["SYNC_BUCKET"],
        Key=key,
        Body=json.dumps(envelope, separators=(",", ":")).encode("utf-8"),
        ContentType="application/json",
        ServerSideEncryption="AES256",
    )

    return response(200, {"ok": True, "bucket": os.environ["SYNC_BUCKET"], "key": key})
