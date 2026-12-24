import { Stack, useRouter } from 'expo-router';
import StateMessage from '@/components/StateMessage';
import { Colors } from '@/constants/Colors';
import { useMarkInteractive } from '@/hooks/useMarkInteractive';
import { useTheme } from '@/hooks/useTheme';

export default function NotFoundScreen() {
  useMarkInteractive();
  const router = useRouter();
  const { actualTheme } = useTheme();

  return (
    <>
      <Stack.Screen options={{ title: 'Page not found', headerShown: false }} />
      <StateMessage
        icon="help-outline"
        title="Page not found"
        message="This page does not exist or has moved."
        action={{ label: 'Go to Home', onPress: () => router.replace('/') }}
        style={{ flex: 1, backgroundColor: Colors[actualTheme].background }}
      />
    </>
  );
}
