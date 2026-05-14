# Snooze module — integration notes

Implements Seed AC 3: a user can **snooze prompts for 5 minutes** or **disable
prompts for the current coding session**. Persisted on the backend so all
clients see the same suppression state.

## Files

| File | Owner of this AC |
| --- | --- |
| `packages/shared/src/snooze.ts` | Pure state machine, used by desktop / web / mobile / CLI hooks |
| `packages/shared/src/snooze.test.ts` | 20 unit tests (vitest) |
| `services/api/app/snooze.py` | FastAPI router + SQLAlchemy model |
| `services/api/tests/test_snooze.py` | 10 pytest tests, in-memory SQLite |

## Backend integration (sibling: `services/api/app/main.py`)

```python
from app import snooze

# Either share one DeclarativeBase across modules, or:
snooze.snooze_metadata.create_all(bind=engine)

app.include_router(snooze.router)
app.dependency_overrides[snooze.get_db] = real_get_db
app.dependency_overrides[snooze.get_current_user_id] = real_auth_dep
```

The prompt-trigger worker (sibling AC: idle-trigger background job) should
gate every dispatch:

```python
from app.snooze import is_prompt_suppressed

if is_prompt_suppressed(db, user_id, active_session_id=session.id):
    return  # silently skip — user is snoozed or has disabled this session
```

## REST contract

| Method | Path | Purpose |
| --- | --- | --- |
| `GET`  | `/v1/prompts/suppression` | Read current state |
| `POST` | `/v1/prompts/snooze` | `{duration_seconds?: int=300}` — snooze for N seconds (default 5 min) |
| `POST` | `/v1/prompts/disable-session` | `{session_id: str}` — disable for active session |
| `DELETE` | `/v1/prompts/suppression` | Clear all suppression |
| `GET` | `/v1/prompts/suppression/decision?active_session_id=...` | Lightweight allow/deny gate for non-Python clients |

## Client integration (desktop / web / mobile / CLI hooks)

The shared `snooze.ts` module exposes a pure reducer + decision function:

```ts
import { reduceSnooze, shouldAllowPrompt, DEFAULT_SNOOZE_MS } from "@musclemon/shared/snooze";

// Local optimistic update after the user clicks "Snooze 5 min":
state = reduceSnooze(state, { type: "snooze", now: Date.now() });

// Before showing a prompt locally (e.g. desktop menu bar before round-trip):
const decision = shouldAllowPrompt({ state, activeSessionId, now: Date.now() });
if (!decision.allowed) return;
```

The desktop menu bar / web dashboard should sync `state` from
`GET /v1/prompts/suppression` on launch and after every snooze/disable
mutation. The CLI hooks call `GET /v1/prompts/suppression/decision` once
per trigger evaluation — the response is small enough to fetch synchronously
on every check without batching.
