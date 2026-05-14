from __future__ import annotations

import pytest

from app.oauth import (
    OAuthCodeRequest,
    OAuthError,
    OAuthProviderConfig,
    build_token_request,
    exchange_oauth_code,
    verify_magic_link,
)


def test_build_token_request_supports_pkce_and_client_secret():
    url, headers, data = build_token_request(
        OAuthProviderConfig(
            provider="google",
            client_id="client-1",
            client_secret="secret-1",
            token_url="https://oauth2.googleapis.com/token",
            profile_url="https://openidconnect.googleapis.com/v1/userinfo",
        ),
        OAuthCodeRequest(
            code="code-1",
            redirect_uri="musclemon://oauth",
            code_verifier="verifier-1",
        ),
    )
    assert url == "https://oauth2.googleapis.com/token"
    assert headers == {"Accept": "application/json"}
    assert data["grant_type"] == "authorization_code"
    assert data["client_secret"] == "secret-1"
    assert data["code_verifier"] == "verifier-1"


def test_exchange_oauth_code_uses_injected_transport_for_profile_subject():
    calls = []

    def transport(method, url, *, headers=None, data=None, json=None):
        calls.append((method, url, headers, data, json))
        if method == "POST":
            return {"access_token": "token-1"}
        return {"id": 12345, "email": "octo@example.com"}

    identity = exchange_oauth_code(
        OAuthProviderConfig(
            provider="github",
            client_id="client-1",
            token_url="https://github.com/login/oauth/access_token",
            profile_url="https://api.github.com/user",
        ),
        OAuthCodeRequest(code="code-1", redirect_uri="https://app.example/callback"),
        transport,
    )
    assert identity.provider == "github"
    assert identity.provider_subject == "12345"
    assert identity.email == "octo@example.com"
    assert calls[1][2]["Authorization"] == "Bearer token-1"


def test_exchange_oauth_code_rejects_missing_access_token():
    def transport(method, url, *, headers=None, data=None, json=None):
        return {}

    with pytest.raises(OAuthError):
        exchange_oauth_code(
            OAuthProviderConfig(
                provider="apple",
                client_id="client-1",
                token_url="https://appleid.apple.com/auth/token",
                profile_url="https://appleid.apple.com/auth/userinfo",
            ),
            OAuthCodeRequest(code="code-1", redirect_uri="https://app.example/callback"),
            transport,
        )


def test_magic_link_verifier_returns_provider_identity():
    identity = verify_magic_link(
        signed_subject="signed-token",
        verifier=lambda token: {"sub": f"user-for-{token}", "email": "magic@example.com"},
    )
    assert identity.provider == "magic_link"
    assert identity.provider_subject == "user-for-signed-token"
    assert identity.access_token == "magic.user-for-signed-token"
