import type { HealthKitBridge, HealthKitWorkoutSummary } from './healthkit';

export interface NativeHealthKitModule {
  isAvailable(): Promise<boolean> | boolean;
  requestPermissions(): Promise<boolean> | boolean;
  readWorkoutsSince(sinceMs: number): Promise<HealthKitWorkoutSummary[]>;
}

declare global {
  // Set by a native module wrapper in production builds, or by tests/dev tools.
  // Expo Go will not provide this value, so callers should handle unavailable.
  // eslint-disable-next-line no-var
  var __MUSCLEMON_HEALTHKIT__: NativeHealthKitModule | undefined;
}

export class MissingHealthKitModuleError extends Error {
  constructor() {
    super('Musclemon HealthKit native module is not installed');
    this.name = 'MissingHealthKitModuleError';
  }
}

export function resolveNativeHealthKitModule(): NativeHealthKitModule | null {
  return globalThis.__MUSCLEMON_HEALTHKIT__ ?? null;
}

export function createNativeHealthKitBridge(
  nativeModule: NativeHealthKitModule | null = resolveNativeHealthKitModule(),
): HealthKitBridge {
  return {
    async isAvailable(): Promise<boolean> {
      if (!nativeModule) return false;
      return Boolean(await nativeModule.isAvailable());
    },
    async requestPermissions(): Promise<boolean> {
      if (!nativeModule) throw new MissingHealthKitModuleError();
      return Boolean(await nativeModule.requestPermissions());
    },
    async readWorkoutsSince(sinceMs: number): Promise<HealthKitWorkoutSummary[]> {
      if (!nativeModule) throw new MissingHealthKitModuleError();
      const workouts = await nativeModule.readWorkoutsSince(sinceMs);
      return workouts.map((workout) => ({
        uuid: String(workout.uuid),
        activityType: String(workout.activityType),
        durationMs: Number(workout.durationMs),
        endedAtMs: Number(workout.endedAtMs),
        reps: workout.reps == null ? null : Number(workout.reps),
      }));
    },
  };
}
