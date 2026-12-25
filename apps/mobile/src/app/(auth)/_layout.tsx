import { useRestoreSession } from '@wisetalk/features-auth';
import { Stack } from 'expo-router';

import '../../config/auth';

export default function AuthLayout() {
  useRestoreSession();
  return <Stack screenOptions={{ headerShown: false }} />;
}
