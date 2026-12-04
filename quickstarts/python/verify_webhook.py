import hashlib
import hmac
import os
import re
import time


def webhook_is_valid(headers, raw_body: bytes) -> bool:
    """Verify the exact received bytes before parsing JSON."""
    key = os.getenv("VLOGME_API_KEY")
    if not key or not isinstance(raw_body, bytes):
        return False
    try:
        values = [(name.lower(), value) for name, value in headers.items()]
    except (AttributeError, TypeError):
        return False
    timestamps = [value for name, value in values if name == "x-vlogme-timestamp"]
    signatures = [value for name, value in values if name == "x-vlogme-signature"]
    if len(timestamps) != 1 or len(signatures) != 1:
        return False
    timestamp, received = timestamps[0], signatures[0]
    if not isinstance(timestamp, str) or not re.fullmatch(r"[0-9]{1,12}", timestamp):
        return False
    if not isinstance(received, str) or not re.fullmatch(r"v1=[0-9a-f]{64}", received):
        return False
    if abs(time.time() - int(timestamp)) > 300:
        return False
    signing_key = hashlib.sha256(key.encode()).digest()
    expected = "v1=" + hmac.new(signing_key, timestamp.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, received)


# After verification, parse the body and store its event id durably.
# Acknowledge duplicates without handling the same event again.
