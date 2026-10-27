import { OnboardingView } from '@/components/tenant/onboarding/onboarding-view';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('onboarding');

export default function OnboardingPage() {
  return <OnboardingView />;
}
