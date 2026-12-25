import { i18n as authI18n } from '@wisetalk/features-auth';
import { LinkedDevicesScreen } from '@wisetalk/features-devices';
import { useRouter } from 'expo-router';

export default function DevicesRoute() {
  const router = useRouter();
  return <LinkedDevicesScreen language={authI18n.language} onBack={() => router.back()} />;
}
