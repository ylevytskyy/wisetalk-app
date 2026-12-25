import { ContactsScreen } from '@wisetalk/features-chat';
import { useRouter } from 'expo-router';

export default function ContactsRoute() {
  const router = useRouter();
  return (
    <ContactsScreen
      onBack={() => router.back()}
      onOpenConversation={(id) => router.replace({ pathname: '/chat/[id]', params: { id } })}
    />
  );
}
