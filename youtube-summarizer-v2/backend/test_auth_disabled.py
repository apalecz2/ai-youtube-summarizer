"""Self-check for AUTH_DISABLED. Run from backend/: python test_auth_disabled.py"""
from fastapi import HTTPException

from app import config
from app.security import require_auth


def allowed(disabled: bool, site: str | None) -> bool:
    config.AUTH_DISABLED = disabled
    try:
        require_auth(x_api_key=None, session=None, sec_fetch_site=site)
        return True
    except HTTPException:
        return False


assert not allowed(False, "same-origin")  # login still enforced by default
assert allowed(True, "same-origin")
assert allowed(True, None)                # scripts send no Sec-Fetch-Site
assert not allowed(True, "cross-site")    # other websites stay locked out
print("ok")
