import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CameraView, useCameraPermissions } from 'expo-camera';
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  createMobileApiClient,
  type MobileApiClient,
} from '../api/client';
import {
  createSubmissionController,
  type SubmissionController,
  type SubmissionView,
} from '../api/workout-submission';
import type { RootStackParamList } from '../navigation/types';
import {
  createPoseDetector,
  type Frame,
  type PoseDetector,
} from '../pose/detector';
import {
  type ExerciseType,
  type RepCounterState,
  type RepEvent,
  initRepCounter,
  ingestPose,
} from '../pose/rep-counter';

type Props = NativeStackScreenProps<RootStackParamList, 'Camera'> & {
  /** Optional pre-built API client. When omitted the screen creates
   *  its own from `process.env.EXPO_PUBLIC_API_BASE_URL`. Tests inject
   *  a stub client to assert the submission flow without touching the
   *  network. */
  apiClient?: MobileApiClient;
};

/** Hard-coded for the PoC demo: 10 pushups verifies a workout. */
const TARGET_EXERCISE: ExerciseType = 'pushup';
const TARGET_REPS = 10;

/** Frame-loop cadence. ~6 fps is enough for slow-cycle exercise tracking. */
const FRAME_INTERVAL_MS = 160;

/**
 * Camera screen for workout verification.
 *
 * Flow:
 *   1. Ask for camera permission (privacy-explicit copy in app.json).
 *   2. Mount CameraView (preview-only, frames stay on device).
 *   3. Lazy-init the on-device pose detector (TFJS MoveNet, falls back to
 *      a deterministic stub if native modules aren't loaded — see
 *      `pose/detector.ts`).
 *   4. Drive an interval-based inference loop that captures the most
 *      recent frame, runs MoveNet, and feeds keypoints into the pure
 *      rep-counter state machine in `pose/rep-counter.ts`.
 *   5. Show the live rep count + phase in an overlay; when reps reach
 *      `TARGET_REPS`, navigate back with a "verified" result.
 *
 * Privacy: nothing in this screen records, persists, or transmits frames.
 * The frame buffer feeds the model and is discarded immediately after
 * inference. The CameraView preview is the only on-screen rendering.
 */
export function CameraScreen({ navigation, apiClient }: Props): JSX.Element {
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = React.useRef<CameraView | null>(null);
  const detectorRef = React.useRef<PoseDetector | null>(null);

  const [counterState, setCounterState] = React.useState<RepCounterState>(() =>
    initRepCounter(TARGET_EXERCISE),
  );
  const [detectorStatus, setDetectorStatus] = React.useState<
    'idle' | 'loading' | 'ready' | 'error'
  >('idle');
  const [detectorBackend, setDetectorBackend] = React.useState<
    PoseDetector['backend'] | null
  >(null);
  const [verified, setVerified] = React.useState(false);
  const verifiedAtRef = React.useRef<number | null>(null);
  const sessionStartedAtRef = React.useRef<number>(Date.now());

  // ---- Submission controller -------------------------------------------
  // Lazily build the API client + submission controller once per mount so
  // the props-injected client (used by tests) takes precedence over the
  // env-configured default. Both are torn down on unmount so any in-flight
  // submission is aborted cleanly.
  const controllerRef = React.useRef<SubmissionController | null>(null);
  const [submissionView, setSubmissionView] = React.useState<SubmissionView>(
    () => ({
      status: 'idle',
      pendingXp: 0,
      result: null,
      errorMessage: '',
      canRetry: false,
      isSubmitting: false,
      attempt: 0,
    }),
  );
  React.useEffect(() => {
    const client = apiClient ?? createMobileApiClient();
    const controller = createSubmissionController({ client });
    controllerRef.current = controller;
    const unsubscribe = controller.subscribe(setSubmissionView);
    return () => {
      unsubscribe();
      controller.destroy();
      controllerRef.current = null;
    };
  }, [apiClient]);

  // Spin up the detector once the user has granted permission.
  React.useEffect(() => {
    if (!permission?.granted) return;
    let cancelled = false;
    setDetectorStatus('loading');
    void (async () => {
      try {
        const det = await createPoseDetector();
        if (cancelled) {
          await det.dispose();
          return;
        }
        detectorRef.current = det;
        setDetectorBackend(det.backend);
        setDetectorStatus('ready');
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[CameraScreen] detector init failed', err);
        if (!cancelled) setDetectorStatus('error');
      }
    })();
    return () => {
      cancelled = true;
      const det = detectorRef.current;
      detectorRef.current = null;
      if (det) void det.dispose();
    };
  }, [permission?.granted]);

  // Frame loop: only runs while the detector is ready and the goal hasn't
  // been hit. We tear down on unmount or when verification completes.
  React.useEffect(() => {
    if (detectorStatus !== 'ready') return;
    if (verified) return;
    let stopped = false;
    let inFlight = false;

    const tick = async (): Promise<void> => {
      if (stopped || inFlight) return;
      const det = detectorRef.current;
      const cam = cameraRef.current;
      if (!det || !cam) return;
      inFlight = true;
      try {
        const frame = await captureFrame(cam);
        if (!frame || stopped) return;
        const detected = await det.detect(frame);
        if (!detected || stopped) return;
        setCounterState((prev) => {
          const { state, events } = ingestPose(prev, detected);
          if (events.length > 0) onRepEvents(events);
          return state;
        });
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[CameraScreen] frame loop error', err);
      } finally {
        inFlight = false;
      }
    };

    const handle = setInterval(() => {
      void tick();
    }, FRAME_INTERVAL_MS);
    return () => {
      stopped = true;
      clearInterval(handle);
    };
  }, [detectorStatus, verified]);

  // Trigger verification once the rep target lands.
  React.useEffect(() => {
    if (counterState.reps >= TARGET_REPS && !verified) {
      verifiedAtRef.current = Date.now();
      setVerified(true);
    }
  }, [counterState.reps, verified]);

  // Auto-submit once verified. The controller's reducer no-ops a
  // duplicate submit so this is safe to retrigger if the effect runs
  // again before the request resolves. We swallow the rejection here
  // because the typed error already lives on `submissionView.errorMessage`
  // — the controller is the single source of truth for the UI.
  React.useEffect(() => {
    if (!verified) return;
    if (submissionView.status !== 'idle') return;
    const controller = controllerRef.current;
    if (!controller) return;
    const completedAtMs = verifiedAtRef.current ?? Date.now();
    const durationMs = Math.max(
      0,
      completedAtMs - sessionStartedAtRef.current,
    );
    void controller
      .submit({
        exercise: TARGET_EXERCISE,
        reps: counterState.reps,
        verification: 'camera_pose',
        durationMs,
        completedAtMs,
      })
      .catch(() => {
        // Already reflected in the view; nothing else to do here.
      });
  }, [verified, submissionView.status, counterState.reps]);

  // Manual retry handler for the error banner. Reads the controller
  // ref so the same callback works across render cycles.
  const handleRetry = React.useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    void controller.retry().catch(() => {
      // Already reflected in the view.
    });
  }, []);

  // "Done" handler used after a successful submission. Resets the
  // controller so the screen is in a clean state on next mount, then
  // navigates back to Home where the pet popover will reflect the
  // newly granted XP.
  const handleDone = React.useCallback(() => {
    const controller = controllerRef.current;
    if (controller) controller.reset();
    navigation.goBack();
  }, [navigation]);

  if (!permission) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator color="#f5f6fa" />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={styles.centered}>
        <Text style={styles.heading}>Camera access needed</Text>
        <Text style={styles.body}>
          Musclemon needs the camera to verify your reps. Video is processed
          on-device and never uploaded.
        </Text>
        <Pressable
          accessibilityRole="button"
          style={styles.primary}
          onPress={() => {
            void requestPermission();
          }}
        >
          <Text style={styles.primaryLabel}>
            {permission.canAskAgain ? 'Grant camera access' : 'Open settings'}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          style={styles.secondary}
          onPress={() => navigation.goBack()}
        >
          <Text style={styles.secondaryLabel}>Not now</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={styles.fill}>
      <CameraView ref={cameraRef} style={styles.fill} facing="front" />
      <View style={styles.overlay} pointerEvents="box-none">
        <View style={styles.statusCard}>
          <Text style={styles.statusLabel}>Pushups</Text>
          <Text style={styles.statusValue}>
            {counterState.reps} / {TARGET_REPS}
          </Text>
          <Text style={styles.statusMeta}>
            {detectorStatus === 'loading' && 'Loading on-device model…'}
            {detectorStatus === 'ready' &&
              `Tracking · ${detectorBackend === 'movenet' ? 'MoveNet' : 'stub'} · phase: ${counterState.phase}`}
            {detectorStatus === 'error' && 'Pose detector unavailable'}
            {detectorStatus === 'idle' && 'Waiting on camera permission'}
          </Text>
          {verified && (
            <Text style={styles.statusVerified}>
              Verified · {TARGET_REPS} reps complete
            </Text>
          )}
        </View>

        {verified && (
          <SubmissionPanel
            view={submissionView}
            onRetry={handleRetry}
            onDone={handleDone}
          />
        )}

        <Text style={styles.overlayHint}>
          Frame yourself for the workout. Frames stay on this device.
        </Text>
        {!verified && (
          <Pressable
            accessibilityRole="button"
            style={styles.cancel}
            onPress={() => navigation.goBack()}
          >
            <Text style={styles.cancelLabel}>Cancel</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// SubmissionPanel — visual surface for the four UI feedback states
// ---------------------------------------------------------------------------

interface SubmissionPanelProps {
  view: SubmissionView;
  onRetry: () => void;
  onDone: () => void;
}

/**
 * Renders the four UI feedback states required by AC 40003 Sub-AC 3:
 *
 *   * idle / submitting → "Saving your workout…" + spinner.
 *   * success           → "+XP" toast and "Done" CTA.
 *   * error (retryable) → error banner with Retry button.
 *   * error (fatal)     → error banner with Cancel-to-Home only.
 *
 * Kept in this file so the screen is the single component that owns
 * the verification surface; the underlying state machine is in
 * `../api/workout-submission.ts` and is unit-tested headlessly.
 */
function SubmissionPanel(props: SubmissionPanelProps): JSX.Element {
  const { view, onRetry, onDone } = props;
  if (view.status === 'idle' || view.isSubmitting) {
    return (
      <View
        style={styles.submissionCard}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        testID="submission-card-submitting"
      >
        <ActivityIndicator color="#5b8def" />
        <Text style={styles.submissionTitle}>Saving your workout…</Text>
        <Text style={styles.submissionMeta}>
          +{view.pendingXp} XP pending
          {view.attempt > 1 ? ` · attempt ${view.attempt}` : ''}
        </Text>
      </View>
    );
  }
  if (view.status === 'success' && view.result) {
    return (
      <View
        style={styles.submissionCard}
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        testID="submission-card-success"
      >
        <Text style={styles.submissionXp}>+{view.pendingXp} XP</Text>
        <Text style={styles.submissionTitle}>
          {view.result.name} is now level {view.result.level}
        </Text>
        <Text style={styles.submissionMeta}>
          {view.result.evolution_stage} · {view.result.xp} XP total
        </Text>
        <Pressable
          accessibilityRole="button"
          style={[styles.cancel, styles.successCta]}
          onPress={onDone}
          testID="submission-done-button"
        >
          <Text style={styles.cancelLabel}>Done</Text>
        </Pressable>
      </View>
    );
  }
  // error
  return (
    <View
      style={[styles.submissionCard, styles.submissionError]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="submission-card-error"
    >
      <Text style={styles.submissionTitle}>Couldn't save your workout</Text>
      <Text style={styles.submissionMeta}>{view.errorMessage}</Text>
      <View style={styles.submissionButtonRow}>
        {view.canRetry && (
          <Pressable
            accessibilityRole="button"
            style={[styles.cancel, styles.retryCta]}
            onPress={onRetry}
            testID="submission-retry-button"
          >
            <Text style={styles.cancelLabel}>Retry</Text>
          </Pressable>
        )}
        <Pressable
          accessibilityRole="button"
          style={styles.cancel}
          onPress={onDone}
          testID="submission-dismiss-button"
        >
          <Text style={styles.cancelLabel}>
            {view.canRetry ? 'Not now' : 'Close'}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * Capture a single frame from the live camera and decode it into RGBA bytes
 * the detector can consume.
 *
 * `expo-camera` v15's `CameraView` exposes `takePictureAsync` returning a
 * file URI; we read it back as base64 and unpack into a typed array. This
 * is slower than a JSI/GL frame source but keeps the integration entirely
 * within the Expo managed runtime — the detector module itself owns the
 * inference cost. A future iteration can swap in `cameraWithTensors` from
 * `tfjs-react-native` once Expo SDK 51 compatibility lands.
 */
async function captureFrame(camera: CameraView): Promise<Frame | null> {
  const picture = await camera.takePictureAsync({
    quality: 0.4,
    base64: true,
    skipProcessing: true,
    exif: false,
  });
  if (!picture || !picture.base64) return null;
  // Decoding the JPEG into pixel data on the JS thread would be expensive;
  // the real MoveNet path expects a Tensor3D anyway. We hand the detector
  // a frame descriptor and let it pull pixels via its own image decoder
  // when the TFJS backend is live. The stub backend ignores `rgba` and only
  // reads `tsMs`, so we ship an empty buffer here and let the detector
  // module decide how to ingest it.
  const rgba = base64ToBytes(picture.base64);
  return {
    width: picture.width,
    height: picture.height,
    rgba,
    tsMs: Date.now(),
  };
}

function base64ToBytes(b64: string): Uint8Array {
  // RN doesn't ship `atob` for binary data reliably, but Hermes/JSC both
  // expose `globalThis.atob`. Fall back to a manual decode if missing.
  const decoder =
    (globalThis as { atob?: (s: string) => string }).atob ?? manualAtob;
  const bin = decoder(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i) & 0xff;
  return out;
}

const B64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function manualAtob(input: string): string {
  const str = input.replace(/=+$/, '');
  let output = '';
  for (
    let bc = 0, bs = 0, buffer: number, i = 0;
    i < str.length;
    i++
  ) {
    const c = str.charAt(i);
    const idx = B64_ALPHABET.indexOf(c);
    if (idx === -1) continue;
    buffer = idx;
    bs = bc % 4 ? bs * 64 + buffer : buffer;
    if (bc++ % 4) {
      output += String.fromCharCode(0xff & (bs >> ((-2 * bc) & 6)));
    }
  }
  return output;
}

function onRepEvents(events: ReadonlyArray<RepEvent>): void {
  // Future hook for haptics / sfx. The XP grant happens server-side after
  // the screen submits the verified rep total.
  for (const ev of events) {
    // eslint-disable-next-line no-console
    console.log(`[CameraScreen] rep ${ev.index} (${ev.exercise}) @${ev.tsMs}`);
  }
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
    backgroundColor: '#000',
  },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 16,
    backgroundColor: '#0b0d12',
  },
  heading: {
    color: '#f5f6fa',
    fontSize: 22,
    fontWeight: '700',
  },
  body: {
    color: '#9aa0ad',
    fontSize: 15,
    textAlign: 'center',
  },
  primary: {
    marginTop: 8,
    paddingHorizontal: 24,
    paddingVertical: 12,
    backgroundColor: '#5b8def',
    borderRadius: 999,
  },
  primaryLabel: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
  secondary: {
    paddingHorizontal: 24,
    paddingVertical: 10,
  },
  secondaryLabel: {
    color: '#9aa0ad',
    fontSize: 14,
  },
  overlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    padding: 24,
    gap: 16,
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusCard: {
    alignSelf: 'stretch',
    padding: 16,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.55)',
    gap: 4,
  },
  statusLabel: {
    color: '#9aa0ad',
    fontSize: 12,
    textTransform: 'uppercase',
    letterSpacing: 1,
  },
  statusValue: {
    color: '#f5f6fa',
    fontSize: 36,
    fontWeight: '700',
  },
  statusMeta: {
    color: '#9aa0ad',
    fontSize: 13,
  },
  statusVerified: {
    marginTop: 4,
    color: '#7be4a3',
    fontSize: 14,
    fontWeight: '600',
  },
  overlayHint: {
    color: '#fff',
    fontSize: 14,
    textAlign: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 8,
    overflow: 'hidden',
  },
  cancel: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    backgroundColor: 'rgba(255,255,255,0.15)',
    borderRadius: 999,
  },
  cancelLabel: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  submissionCard: {
    alignSelf: 'stretch',
    padding: 16,
    borderRadius: 12,
    backgroundColor: 'rgba(15,18,24,0.85)',
    gap: 8,
    alignItems: 'center',
  },
  submissionError: {
    backgroundColor: 'rgba(60,18,18,0.85)',
  },
  submissionTitle: {
    color: '#f5f6fa',
    fontSize: 16,
    fontWeight: '600',
    textAlign: 'center',
  },
  submissionMeta: {
    color: '#9aa0ad',
    fontSize: 13,
    textAlign: 'center',
  },
  submissionXp: {
    color: '#7be4a3',
    fontSize: 28,
    fontWeight: '700',
  },
  submissionButtonRow: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
  },
  retryCta: {
    backgroundColor: '#5b8def',
  },
  successCta: {
    backgroundColor: '#28a36a',
    marginTop: 4,
  },
});
