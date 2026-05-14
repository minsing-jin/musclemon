import type {
  MobileApiClient,
  PushDeviceInput,
  PushDeviceRecord,
  PushPlatform,
  PushProvider,
} from '../api/client';

export interface NativePushBridge {
  getPlatform(): PushPlatform;
  getPermissionStatus(): Promise<'granted' | 'denied' | 'undetermined'>;
  requestPermissions(): Promise<'granted' | 'denied'>;
  getDevicePushToken(): Promise<string | null>;
}

export interface RegisterPushResult {
  status: 'registered' | 'permission_denied' | 'token_unavailable';
  record: PushDeviceRecord | null;
}

export function providerForPlatform(platform: PushPlatform): PushProvider {
  if (platform === 'ios') return 'apns';
  if (platform === 'android') return 'fcm';
  return 'web_push';
}

export async function registerPushNotifications(
  bridge: NativePushBridge,
  client: MobileApiClient,
): Promise<RegisterPushResult> {
  const existing = await bridge.getPermissionStatus();
  const permission =
    existing === 'undetermined' ? await bridge.requestPermissions() : existing;
  if (permission !== 'granted') {
    return { status: 'permission_denied', record: null };
  }
  const token = await bridge.getDevicePushToken();
  if (!token) {
    return { status: 'token_unavailable', record: null };
  }
  const platform = bridge.getPlatform();
  const input: PushDeviceInput = {
    platform,
    provider: providerForPlatform(platform),
    token,
  };
  return {
    status: 'registered',
    record: await client.registerPushDevice(input),
  };
}
