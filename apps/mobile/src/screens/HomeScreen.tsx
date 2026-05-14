import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { RootStackParamList } from '../navigation/types';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

export function HomeScreen({ navigation }: Props): JSX.Element {
  return (
    <View style={styles.container}>
      <Text style={styles.title}>Musclemon</Text>
      <Text style={styles.subtitle}>
        Verify a workout with the on-device camera to feed your pet.
      </Text>
      <Pressable
        accessibilityRole="button"
        style={styles.cta}
        onPress={() => navigation.navigate('Camera')}
      >
        <Text style={styles.ctaLabel}>Open Camera</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 16,
    backgroundColor: '#0b0d12',
  },
  title: {
    fontSize: 32,
    fontWeight: '700',
    color: '#f5f6fa',
  },
  subtitle: {
    fontSize: 15,
    textAlign: 'center',
    color: '#9aa0ad',
  },
  cta: {
    marginTop: 24,
    paddingHorizontal: 24,
    paddingVertical: 14,
    backgroundColor: '#5b8def',
    borderRadius: 999,
  },
  ctaLabel: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '600',
  },
});
