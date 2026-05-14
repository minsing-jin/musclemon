"""OAuth code-exchange boundary for production providers.

The FastAPI route in ``gameplay.py`` still accepts a demo provider subject for
local tests. This module defines the production seam: provider-specific token
exchange and subject verification with injectable HTTP transport so CI can
exercise the contract without touching GitHub, Google, Apple, or email APIs.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Literal, Mapping, Optional, Protocol

from pydantic import BaseModel, ConfigDict, Field


OAuthProvider = Literal["github", "google", "apple", "magic_link"]


class OAuthError(RuntimeError):
    """Raised when provider exchange or profile verification fails."""


class HttpTransport(Protocol):
    def __call__(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        data: Mapping[str, str] | None = None,
        json: Mapping[str, Any] | None = None,
    ) -> Mapping[str, Any]:
        ...


class OAuthCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=2048)
    redirect_uri: str = Field(min_length=1, max_length=2048)
    code_verifier: Optional[str] = Field(default=None, min_length=1, max_length=512)


@dataclass(frozen=True)
class OAuthProviderConfig:
    provider: OAuthProvider
    client_id: str
    client_secret: str | None = None
    token_url: str = ""
    profile_url: str = ""
    audience: str | None = None


@dataclass(frozen=True)
class ProviderIdentity:
    provider: OAuthProvider
    provider_subject: str
    email: str | None
    access_token: str


def build_token_request(
    config: OAuthProviderConfig,
    request: OAuthCodeRequest,
) -> tuple[str, dict[str, str], dict[str, str]]:
    if config.provider == "magic_link":
        raise OAuthError("magic_link does not use OAuth token exchange")
    if not config.token_url:
        raise OAuthError(f"{config.provider} token_url is not configured")
    payload = {
        "grant_type": "authorization_code",
        "client_id": config.client_id,
        "code": request.code,
        "redirect_uri": request.redirect_uri,
    }
    if config.client_secret:
        payload["client_secret"] = config.client_secret
    if request.code_verifier:
        payload["code_verifier"] = request.code_verifier
    headers = {"Accept": "application/json"}
    return config.token_url, headers, payload


def exchange_oauth_code(
    config: OAuthProviderConfig,
    request: OAuthCodeRequest,
    transport: HttpTransport,
) -> ProviderIdentity:
    token_url, headers, payload = build_token_request(config, request)
    token_body = transport("POST", token_url, headers=headers, data=payload)
    access_token = token_body.get("access_token")
    if not isinstance(access_token, str) or not access_token:
        raise OAuthError(f"{config.provider} token response did not include access_token")
    if not config.profile_url:
        raise OAuthError(f"{config.provider} profile_url is not configured")
    profile = transport(
        "GET",
        config.profile_url,
        headers={"Accept": "application/json", "Authorization": f"Bearer {access_token}"},
    )
    subject = _extract_subject(config.provider, profile)
    email = profile.get("email")
    return ProviderIdentity(
        provider=config.provider,
        provider_subject=subject,
        email=email if isinstance(email, str) else None,
        access_token=access_token,
    )


def verify_magic_link(
    *,
    signed_subject: str,
    verifier: Callable[[str], Mapping[str, Any]],
) -> ProviderIdentity:
    payload = verifier(signed_subject)
    subject = payload.get("sub")
    if not isinstance(subject, str) or not subject:
        raise OAuthError("magic link verifier did not return sub")
    email = payload.get("email")
    return ProviderIdentity(
        provider="magic_link",
        provider_subject=subject,
        email=email if isinstance(email, str) else None,
        access_token=f"magic.{subject}",
    )


def _extract_subject(provider: OAuthProvider, profile: Mapping[str, Any]) -> str:
    if provider == "github":
        raw = profile.get("id")
    else:
        raw = profile.get("sub")
    if raw is None:
        raise OAuthError(f"{provider} profile did not include a stable subject")
    subject = str(raw)
    if not subject:
        raise OAuthError(f"{provider} profile subject was empty")
    return subject


__all__ = [
    "OAuthCodeRequest",
    "OAuthError",
    "OAuthProviderConfig",
    "ProviderIdentity",
    "build_token_request",
    "exchange_oauth_code",
    "verify_magic_link",
]
