import { describe, expect, it, vi } from 'vitest';

import {
  healthKitSummaryToWorkoutInput,
  mapHealthKitActivity,
  syncHealthKitWorkouts,
  type HealthKitBridge,
} from '../src/health/healthkit';
import {
  createNativeHealthKitBridge,
  MissingHealthKitModuleError,
} from '../src/health/native-healthkit';
import {
  providerForPlatform,
  registerPushNotifications,
  type NativePushBridge,
} from '../src/notifications/push';
import type { MobileApiClient, WirePetStatus } from '../src/api/client';

const PET: WirePetStatus = {
  pet_id: 'pet-1',
  name: 'Bolt',
  species: 'spark',
  xp: 100,
  level: 2,
  evolution_stage: 'hatchling',
  xp_in_current_level: 0,
  xp_to_next_level: 100,
  created_at: '2026-05-07T12:00:00Z',
  updated_at: '2026-05-07T12:01:00Z',
};

function client(): MobileApiClient {
  return {
    submitVerifiedWorkout: vi.fn(),
    submitHealthKitWorkout: vi.fn(async () => PET),
    registerPushDevice: vi.fn(async (input) => ({
      device_id: 'push-1',
      platform: input.platform,
      provider: input.provider,
      enabled: true,
      updated_at: '2026-05-07T12:00:00Z',
    })),
    computeXpGrant: vi.fn(() => 100),
  };
}

describe('HealthKit sync bridge', () => {
  it('maps iOS workout activity types into Musclemon exercises', () => {
    expect(mapHealthKitActivity('HKWorkoutActivityTypeFunctionalStrengthTraining')).toBe('pushup');
    expect(mapHealthKitActivity('HKWorkoutActivityTypeCoreTraining')).toBe('plank');
    expect(mapHealthKitActivity('unknown')).toBeNull();
  });

  it('converts HealthKit summaries into wearable workout input', () => {
    expect(
      healthKitSummaryToWorkoutInput({
        uuid: 'hk-1',
        activityType: 'HKWorkoutActivityTypeHighIntensityIntervalTraining',
        durationMs: 30_000,
        endedAtMs: 1_778_000_000_000,
        reps: null,
      }),
    ).toMatchObject({
      uuid: 'hk-1',
      exercise: 'burpee',
      reps: 6,
      durationMs: 30_000,
    });
  });

  it('requests permission and submits only mapped workouts', async () => {
    const bridge: HealthKitBridge = {
      isAvailable: vi.fn(async () => true),
      requestPermissions: vi.fn(async () => true),
      readWorkoutsSince: vi.fn(async () => [
        {
          uuid: 'hk-1',
          activityType: 'HKWorkoutActivityTypeTraditionalStrengthTraining',
          durationMs: 60_000,
          endedAtMs: 1_778_000_000_000,
          reps: 12,
        },
        {
          uuid: 'hk-skip',
          activityType: 'unsupported',
          durationMs: 60_000,
          endedAtMs: 1_778_000_000_000,
        },
      ]),
    };
    const api = client();
    const result = await syncHealthKitWorkouts(bridge, api, 1_777_000_000_000);
    expect(result).toEqual({ submitted: 1, skipped: 1, latestPet: PET });
    expect(api.submitHealthKitWorkout).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'hk-1', exercise: 'squat', reps: 12 }),
    );
  });

  it('adapts the native HealthKit module shape into the shared bridge contract', async () => {
    const bridge = createNativeHealthKitBridge({
      isAvailable: () => true,
      requestPermissions: async () => true,
      readWorkoutsSince: async (sinceMs) => [
        {
          uuid: `hk-${sinceMs}`,
          activityType: 'HKWorkoutActivityTypeCoreTraining',
          durationMs: 45_000,
          endedAtMs: 1_778_000_000_000,
          reps: undefined,
        },
      ],
    });
    expect(await bridge.isAvailable()).toBe(true);
    expect(await bridge.requestPermissions()).toBe(true);
    expect(await bridge.readWorkoutsSince(123)).toEqual([
      {
        uuid: 'hk-123',
        activityType: 'HKWorkoutActivityTypeCoreTraining',
        durationMs: 45_000,
        endedAtMs: 1_778_000_000_000,
        reps: null,
      },
    ]);
  });

  it('reports unavailable HealthKit when the native module is absent', async () => {
    const bridge = createNativeHealthKitBridge(null);
    expect(await bridge.isAvailable()).toBe(false);
    await expect(bridge.requestPermissions()).rejects.toBeInstanceOf(
      MissingHealthKitModuleError,
    );
  });
});

describe('push notification registration', () => {
  it('selects the correct push provider by platform', () => {
    expect(providerForPlatform('ios')).toBe('apns');
    expect(providerForPlatform('android')).toBe('fcm');
    expect(providerForPlatform('web')).toBe('web_push');
  });

  it('registers an APNs token after permission is granted', async () => {
    const bridge: NativePushBridge = {
      getPlatform: () => 'ios',
      getPermissionStatus: vi.fn(async () => 'undetermined'),
      requestPermissions: vi.fn(async () => 'granted'),
      getDevicePushToken: vi.fn(async () => 'apns-token-123'),
    };
    const api = client();
    const result = await registerPushNotifications(bridge, api);
    expect(result.status).toBe('registered');
    expect(api.registerPushDevice).toHaveBeenCalledWith({
      platform: 'ios',
      provider: 'apns',
      token: 'apns-token-123',
    });
  });

  it('does not register when permission is denied', async () => {
    const bridge: NativePushBridge = {
      getPlatform: () => 'android',
      getPermissionStatus: vi.fn(async () => 'denied'),
      requestPermissions: vi.fn(),
      getDevicePushToken: vi.fn(),
    };
    const api = client();
    const result = await registerPushNotifications(bridge, api);
    expect(result).toEqual({ status: 'permission_denied', record: null });
    expect(api.registerPushDevice).not.toHaveBeenCalled();
  });
});
