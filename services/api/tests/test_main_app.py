from __future__ import annotations

from fastapi.testclient import TestClient
from app.main import create_app


def test_dev_app_wires_all_routers_and_demo_bearer_user():
    client = TestClient(create_app(create_tables=True, database_url="sqlite://"))
    auth = {"Authorization": "Bearer demo.local-user"}
    pet = client.post(
        "/v1/pets/me",
        headers=auth,
        json={"name": "Localmon", "species": "spark"},
    )
    assert pet.status_code == 201, pet.text
    workout = client.post(
        "/v1/workouts/verified",
        headers=auth,
        json={"exercise": "pushup", "reps": 3, "verification": "timer"},
    )
    assert workout.status_code == 201, workout.text
    statusline = client.get("/v1/cli/statusline", headers=auth)
    assert statusline.status_code == 200, statusline.text
    assert "Localmon" in statusline.json()["text"]
