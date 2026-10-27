import { OnboardingBoard } from '@/components/platform/onboarding-board';
import { titleFrom } from '@/lib/metadata';

export const generateMetadata = titleFrom('onboardingBoard');

export default function OnboardingBoardPage() {
  return <OnboardingBoard />;
}
