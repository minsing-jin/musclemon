import type {
  HealthKitWorkoutInput,
  MobileApiClient,
  VerifiedWorkoutInput,
  WirePetStatus,
} from '../api/client';

export interface HealthKitWorkoutSummary {
  uuid: string;
  activityType: string;
  durationMs: number;
  endedAtMs: number;
  reps?: number | null;
}

export interface HealthKitBridge {
  isAvailable(): Promise<boolean>;
  requestPermissions(): Promise<boolean>;
  readWorkoutsSince(sinceMs: number): Promise<HealthKitWorkoutSummary[]>;
}

export interface HealthKitSyncResult {
  submitted: number;
  skipped: number;
  latestPet: WirePetStatus | null;
}

const ACTIVITY_TO_EXERCISE: Readonly<Record<string, VerifiedWorkoutInput['exercise']>> = {
  HKWorkoutActivityTypeFunctionalStrengthTraining: 'pushup',
  HKWorkoutActivityTypeCoreTraining: 'plank',
  HKWorkoutActivityTypeTraditionalStrengthTraining: 'squat',
  HKWorkoutActivityTypeHighIntensityIntervalTraining: 'burpee',
};

export function mapHealthKitActivity(
  activityType: string,
): VerifiedWorkoutInput['exercise'] | null {
  return ACTIVITY_TO_EXERCISE[activityType] ?? null;
}

export function healthKitSummaryToWorkoutInput(
  summary: HealthKitWorkoutSummary,
): HealthKitWorkoutInput | null {
  const exercise = mapHealthKitActivity(summary.activityType);
  if (!exercise) return null;
  const reps = Math.max(1, Math.floor(summary.reps ?? summary.durationMs / 5000));
  return {
    uuid: summary.uuid,
    exercise,
    reps,
    durationMs: Math.max(1, Math.floor(summary.durationMs)),
    completedAtMs: summary.endedAtMs,
  };
}

export async function syncHealthKitWorkouts(
  bridge: HealthKitBridge,
  client: MobileApiClient,
  sinceMs: number,
): Promise<HealthKitSyncResult> {
  if (!(await bridge.isAvailable())) {
    return { submitted: 0, skipped: 0, latestPet: null };
  }
  if (!(await bridge.requestPermissions())) {
    return { submitted: 0, skipped: 0, latestPet: null };
  }
  const summaries = await bridge.readWorkoutsSince(sinceMs);
  let submitted = 0;
  let skipped = 0;
  let latestPet: WirePetStatus | null = null;
  for (const summary of summaries) {
    const input = healthKitSummaryToWorkoutInput(summary);
    if (!input) {
      skipped += 1;
      continue;
    }
    latestPet = await client.submitHealthKitWorkout(input);
    submitted += 1;
  }
  return { submitted, skipped, latestPet };
}
