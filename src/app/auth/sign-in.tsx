import { router, useLocalSearchParams } from 'expo-router';
import { AuthPreviewFlow } from '@/features/onboarding';

export default function SignInRoute() {
  const { email } = useLocalSearchParams<{ email?: string }>();
  return <AuthPreviewFlow mode="sign-in" initialEmail={typeof email === 'string' ? email : ''} onExit={() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }} />;
}
