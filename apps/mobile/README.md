# @musclemon/mobile

Expo React Native app for Musclemon. Scaffold only at this point — covers the
camera screen surface used by workout verification.

## Run

```
npm install
npm --workspace @musclemon/mobile run start    # Expo dev server
npm --workspace @musclemon/mobile run ios      # iOS simulator
npm --workspace @musclemon/mobile run typecheck
```

## Layout

- `App.tsx` — root, mounts `RootNavigator` inside a `SafeAreaProvider`.
- `src/navigation/RootNavigator.tsx` — native-stack with `Home` and `Camera`.
- `src/navigation/types.ts` — `RootStackParamList` shared by screens.
- `src/screens/HomeScreen.tsx` — landing screen, navigates to `Camera`.
- `src/screens/CameraScreen.tsx` — permission gate, live `CameraView`
  preview, on-device pose-detection frame loop, and live rep counter.
- `src/pose/detector.ts` — TFJS MoveNet adapter with deterministic stub
  fallback (used when `tfjs-react-native`/`expo-gl` aren't loaded).
- `src/pose/rep-counter.ts` — pure rep-counting state machine (canonical
  copy in `packages/shared/src/rep-counter.ts`, tests live there).
- `src/api/client.ts` — minimal HTTP client for the FastAPI backend.
  Exposes `submitVerifiedWorkout(input)` which posts to
  `POST /v1/pets/me/grant-xp` (cookie auth + optional `Bearer` token)
  and maps HTTP failures to typed `ApiError`s with a `retryable` flag.
- `src/api/workout-submission.ts` — pure submission state machine
  (`idle` → `submitting` → `success` / `error`) plus a controller
  wrapper (`createSubmissionController`) the camera screen subscribes
  to for UI feedback. Retry semantics live here, not in the screen.

## Testing

```
npm --workspace @musclemon/mobile run test
```

Vitest runs the pure TS suites under Node — the camera screen's
React Native surface is not loaded.

## Pose detection

The camera screen lazy-loads
[`@tensorflow-models/pose-detection`](https://github.com/tensorflow/tfjs-models/tree/master/pose-detection)
(MoveNet SinglePose Lightning) the first time the user lands on it. Each
captured frame is run through the model entirely on-device; the resulting
17-keypoint pose is fed into the rep counter, which uses joint-angle
hysteresis to count pushup/squat/burpee reps and accumulate plank time.

When TFJS native modules aren't available (e.g. Expo Go without a custom
dev client) the detector falls back to a deterministic stub that drives a
simulated pushup waveform, so the UI remains demoable. The live overlay
shows which backend is active.

## Privacy

The camera preview never records or uploads frames. Pose inference runs
on-device; the per-frame pixel buffer is allocated, fed to the model, and
discarded inside the same call. The iOS `NSCameraUsageDescription` and
the `expo-camera` plugin permission strings both state this explicitly.
