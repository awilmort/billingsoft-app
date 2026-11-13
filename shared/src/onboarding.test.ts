import { describe, expect, it } from 'vitest';
import { ONBOARDING_STEPS, onboardingStepsFor } from './onboarding';

const steps = ONBOARDING_STEPS.map((step) => ({ step, done: false }));
const stepNames = (granted: Parameters<typeof onboardingStepsFor>[1]) =>
  onboardingStepsFor(steps, granted).map(({ step }) => step);

describe('onboardingStepsFor', () => {
  it('leaves a member the steps their permissions let them do, and DGII’s directory step to all', () => {
    expect(stepNames(['billing.certificates.manage', 'billing.certification.manage'])).toEqual([
      'certificate',
      'directory',
    ]);
    expect(stepNames([])).toEqual(['directory']);
  });

  it('leaves every step to a member who may do everything, in their order', () => {
    expect(
      stepNames([
        'billing.settings.manage',
        'billing.certificates.manage',
        'billing.sequences.manage',
        'billing.invoices.manage',
      ]),
    ).toEqual([...ONBOARDING_STEPS]);
  });

  it('keeps whatever else each step carries', () => {
    const [first] = onboardingStepsFor(
      [{ step: 'certificate' as const, done: true }],
      ['billing.certificates.manage'],
    );
    expect(first).toEqual({ step: 'certificate', done: true });
  });
});
