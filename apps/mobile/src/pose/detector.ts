/**
 * On-device pose detector adapter.
 *
 * The implementation lazy-loads TensorFlow.js + the MoveNet pose-detection
 * model the first time `createPoseDetector()` is called. Doing it lazily
 * keeps the cold-start cost off the home screen and lets us catch missing
 * native modules (e.g. when running in a stripped-down dev client) and
 * fall back to a deterministic stub that still drives the rep counter for
 * UI smoke tests.
 *
 * Privacy: this module never persists frames. The image tensor handed to
 * the model is allocated, inferred on, and disposed within `detect()`.
 */

import type {
  Keypoint as RepKeypoint,
  KeypointName,
  Pose as RepPose,
} from "./rep-counter";

/**
 * Minimal source frame contract a detector consumes. We accept either
 * raw pixel data (RGBA, height × width) or an already-built tensor in the
 * native shape MoveNet expects. The CameraScreen's frame loop produces
 * the former via `expo-camera`'s `takePictureAsync` + `expo-gl`.
 */
export interface Frame {
  /** Full-frame width in pixels. */
  readonly width: number;
  /** Full-frame height in pixels. */
  readonly height: number;
  /** Tightly packed RGBA bytes, length === width * height * 4. */
  readonly rgba: Uint8Array;
  /** Sample timestamp, ms. */
  readonly tsMs: number;
}

export interface PoseDetector {
  /** Run inference on a single frame. Returns null if no body was detected. */
  detect(frame: Frame): Promise<RepPose | null>;
  /** Free model + tensor memory. Idempotent. */
  dispose(): Promise<void>;
  /** Diagnostic label so the UI can show which backend is live. */
  readonly backend: "movenet" | "stub";
}

export interface CreateDetectorOptions {
  /**
   * Force the stub detector. Useful in CI / preview builds that lack the
   * `expo-gl`/`tfjs-react-native` native modules.
   */
  readonly forceStub?: boolean;
  /** Override clock for the stub — tests pass a deterministic clock. */
  readonly now?: () => number;
}

/**
 * Build the best-available detector for this environment. Tries TFJS
 * MoveNet first; on any import / init failure logs a single warning and
 * returns a stub so the camera screen can still demonstrate the rep loop.
 */
export async function createPoseDetector(
  options: CreateDetectorOptions = {},
): Promise<PoseDetector> {
  if (options.forceStub) return createStubDetector(options);
  try {
    return await createMoveNetDetector();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[musclemon] MoveNet unavailable, falling back to stub detector",
      err,
    );
    return createStubDetector(options);
  }
}

// ---------------------------------------------------------------------------
// MoveNet (TensorFlow.js) implementation
// ---------------------------------------------------------------------------

/**
 * Names MoveNet emits, in MoveNet ordering. Matches @tensorflow-models/
 * pose-detection's MoveNet output exactly.
 */
const MOVENET_KEYPOINT_NAMES: ReadonlyArray<KeypointName> = [
  "nose",
  "left_eye",
  "right_eye",
  "left_ear",
  "right_ear",
  "left_shoulder",
  "right_shoulder",
  "left_elbow",
  "right_elbow",
  "left_wrist",
  "right_wrist",
  "left_hip",
  "right_hip",
  "left_knee",
  "right_knee",
  "left_ankle",
  "right_ankle",
];

async function createMoveNetDetector(): Promise<PoseDetector> {
  // Dynamic imports so a missing native module fails inside `createPoseDetector`'s
  // try/catch instead of at app boot.
  const tf = await import("@tensorflow/tfjs");
  // tfjs-react-native registers the rn-webgl backend as a side effect.
  await import("@tensorflow/tfjs-react-native");
  const poseDetection = await import("@tensorflow-models/pose-detection");

  await tf.ready();

  const model = poseDetection.SupportedModels.MoveNet;
  const detector = await poseDetection.createDetector(model, {
    modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING,
    enableSmoothing: true,
  });

  return {
    backend: "movenet",
    async detect(frame: Frame): Promise<RepPose | null> {
      // Wrap in tf.tidy so all intermediate tensors are reclaimed even if
      // the inference call throws.
      const input = tf.tidy(() => {
        const flat = tf.tensor3d(
          // tfjs accepts a typed array directly; we just need to drop the
          // alpha channel because MoveNet wants RGB.
          rgbaToRgb(frame.rgba),
          [frame.height, frame.width, 3],
          "int32",
        );
        return flat;
      });
      try {
        const results = await detector.estimatePoses(
          input as unknown as Parameters<typeof detector.estimatePoses>[0],
          { maxPoses: 1, flipHorizontal: false },
        );
        if (results.length === 0) return null;
        const first = results[0];
        if (!first) return null;
        const keypoints: RepKeypoint[] = first.keypoints.map((k, i) => ({
          name: (k.name as KeypointName | undefined) ??
            MOVENET_KEYPOINT_NAMES[i] ??
            "nose",
          x: k.x,
          y: k.y,
          score: k.score ?? 0,
        }));
        return { keypoints, tsMs: frame.tsMs };
      } finally {
        input.dispose();
      }
    },
    async dispose() {
      detector.dispose();
    },
  };
}

function rgbaToRgb(rgba: Uint8Array): Uint8Array {
  const pixels = rgba.length / 4;
  const out = new Uint8Array(pixels * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
    out[j] = rgba[i] ?? 0;
    out[j + 1] = rgba[i + 1] ?? 0;
    out[j + 2] = rgba[i + 2] ?? 0;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stub implementation
// ---------------------------------------------------------------------------

/**
 * Deterministic stub: emits a sinusoidally-flexing pushup at ~1 rep / 2s.
 * Used when TFJS native modules aren't available (Expo Go preview, e2e
 * snapshots, CI). Lets the rep counter and UI flow be demoed without a
 * real model. Not a substitute for on-device inference in production.
 */
function createStubDetector(options: CreateDetectorOptions): PoseDetector {
  const now = options.now ?? Date.now;
  const startMs = now();
  return {
    backend: "stub",
    async detect(frame: Frame): Promise<RepPose | null> {
      const elapsed = frame.tsMs - startMs;
      // Sweep elbow angle from 170° (extended) to 60° (deep) and back over 2s.
      const cycleMs = 2_000;
      const t = (elapsed % cycleMs) / cycleMs;
      // Triangle wave so we cleanly cross both thresholds.
      const tri = t < 0.5 ? 1 - 2 * t : 2 * t - 1; // 1 → 0 → 1
      const elbow = 60 + (170 - 60) * tri;
      return {
        tsMs: frame.tsMs,
        keypoints: stubPushupKeypoints(elbow),
      };
    },
    async dispose() {
      /* noop */
    },
  };
}

function stubPushupKeypoints(elbowDeg: number): RepKeypoint[] {
  const rad = (elbowDeg * Math.PI) / 180;
  // Place one full body's worth of keypoints. Only the pushup-relevant
  // ones need real coordinates; the rest are zeroed at high score so the
  // rep counter sees a complete pose if it ever queries them.
  const wristX = Math.sin(rad);
  const wristY = -Math.cos(rad) + 1;
  const points: RepKeypoint[] = [
    { name: "nose", x: 0, y: -0.3, score: 0.95 },
    { name: "left_eye", x: -0.05, y: -0.35, score: 0.9 },
    { name: "right_eye", x: 0.05, y: -0.35, score: 0.9 },
    { name: "left_ear", x: -0.1, y: -0.32, score: 0.85 },
    { name: "right_ear", x: 0.1, y: -0.32, score: 0.85 },
    { name: "left_shoulder", x: 0, y: 0, score: 0.95 },
    { name: "right_shoulder", x: 0.1, y: 0, score: 0.95 },
    { name: "left_elbow", x: 0, y: 1, score: 0.95 },
    { name: "right_elbow", x: 0.1, y: 1, score: 0.95 },
    { name: "left_wrist", x: wristX, y: wristY, score: 0.95 },
    { name: "right_wrist", x: 0.1 + wristX, y: wristY, score: 0.95 },
    { name: "left_hip", x: 0, y: 1.6, score: 0.9 },
    { name: "right_hip", x: 0.1, y: 1.6, score: 0.9 },
    { name: "left_knee", x: 0, y: 2.4, score: 0.85 },
    { name: "right_knee", x: 0.1, y: 2.4, score: 0.85 },
    { name: "left_ankle", x: 0, y: 3.0, score: 0.85 },
    { name: "right_ankle", x: 0.1, y: 3.0, score: 0.85 },
  ];
  return points;
}
